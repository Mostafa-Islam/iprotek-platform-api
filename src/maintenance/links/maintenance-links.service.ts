/**
 * File: src/maintenance/links/maintenance-links.service.ts
 * Purpose: What the Maintenance module offers to the rest of the platform (Step 43), through two core registries:
 *          - ModuleLinks: the vendor list, the work-order categories, a new work order, a new work request — made by this module's
 *            own services, so every rule, setting and audit row stays here
 *          - RatingRegistry: work orders that came from a resident's work request and are completed can be rated by that resident
 */
import { ForbiddenException, Injectable, type OnModuleInit } from "@nestjs/common";
import { actorCan, DataScopeService } from "../../auth/data-scope.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { ModuleLinks, type MaintenanceLink, type NewWorkOrder, type NewWorkRequest } from "../../module-links/module-links.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { RatingRegistry, type RateableJob, type RatingJobs } from "../../ratings/rating-registry.js";
import { WorkOrdersService } from "../work-orders/work-orders.service.js";
import { WorkRequestsService } from "../work-requests/work-requests.service.js";

type Tx = Prisma.TransactionClient;

const JOB_SELECT = {
    id: true,
    woNumber: true,
    title: true,
    completedAt: true, // null again when the work order is reopened
    buildingId: true,
    unitId: true,
    category: { select: { id: true, name: true } },
    vendor: { select: { id: true, name: true } },
    assignees: { select: { id: true, name: true } },
    request: { select: { requesterResidentId: true } },
} satisfies Prisma.WorkOrderSelect;

const toJob = (w: Prisma.WorkOrderGetPayload<{ select: typeof JOB_SELECT }>): RateableJob => ({
    id: w.id,
    code: w.woNumber,
    title: w.title,
    doneAt: w.completedAt,
    buildingId: w.buildingId,
    unitId: w.unitId,
    residentId: w.request?.requesterResidentId ?? null,
    staff: w.assignees,
    vendor: w.vendor,
    category: w.category,
    service: null,
});

@Injectable()
export class MaintenanceLinksService implements MaintenanceLink, RatingJobs, OnModuleInit {
    readonly source = "WORK_ORDER" as const;
    readonly module = "maintenance";

    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly workOrders: WorkOrdersService,
        private readonly workRequests: WorkRequestsService,
        private readonly links: ModuleLinks, // core
        private readonly ratings: RatingRegistry, // core
    ) { }

    onModuleInit() {
        this.links.register("maintenance", this);
        this.ratings.register(this);
    }

    // ---------- ModuleLinks ----------

    vendors(companyCode: string) {
        return this.prisma.vendor.findMany({ where: { company: { code: companyCode }, status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true, name: true } });
    }

    workOrderCategories(companyCode: string) {
        return this.prisma.category.findMany({ where: { company: { code: companyCode }, type: "WORK_ORDER" }, orderBy: { name: "asc" }, select: { id: true, name: true } });
    }

    async createWorkOrder(companyCode: string, userId: string, input: NewWorkOrder, afterCreate: (tx: Tx, created: { id: string; code: string }) => Promise<void>) {
        if (!actorCan(await this.scopes.actor(userId), "work-orders.create")) throw new ForbiddenException("This needs the work-orders.create permission");
        const created = await this.workOrders.create(companyCode, userId, { ...input, assigneeIds: [] }, (tx, wo) => afterCreate(tx, { id: wo.id, code: wo.woNumber }));
        return { id: created.id, code: created.woNumber };
    }

    createWorkRequest(tx: Tx, input: NewWorkRequest) {
        return this.workRequests.createForResident(tx, input);
    }

    // ---------- RatingRegistry ----------

    async find(companyId: string, id: string) {
        const w = await this.prisma.workOrder.findFirst({ where: { id, companyId, request: { isNot: null } }, select: JOB_SELECT });
        return w && toJob(w);
    }

    async doneSince(companyId: string, residentId: string, since: Date) {
        const rows = await this.prisma.workOrder.findMany({ where: { companyId, completedAt: { gte: since }, status: { in: ["COMPLETED", "CLOSED"] }, request: { is: { requesterResidentId: residentId } } }, select: JOB_SELECT });
        return rows.map(toJob);
    }
}
