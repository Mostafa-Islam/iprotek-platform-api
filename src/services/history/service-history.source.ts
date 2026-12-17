/**
 * File: src/services/history/service-history.source.ts
 * Purpose: History source "services" (Step 43), registered in the core HistoryRegistry: the service requests of the unit / building at
 *          their visit time (service-requests.view + scope) and its move-in / move-out forms when they were made (inspections.view +
 *          scope). The mapping is pure (serviceEvent, inspectionEvent), tested in service-history.spec.ts.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { actorCan } from "../../auth/data-scope.js";
import type { InspectionStatus, ServiceRequestStatus } from "../../generated/prisma/client.js";
import { HistoryRegistry } from "../../history/history-registry.js";
import { wantsType, type HistoryContext, type HistoryEvent, type HistoryPlace, type HistorySource, type HistorySourceResult } from "../../history/history.types.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { INSPECTION_STATUSES } from "../inspections/inspection.schema.js";
import { REQUEST_STATUSES } from "../requests/service-request.schema.js";
import { inspectionScope, requestScope } from "../service-scope.js";

type Place = Pick<HistoryPlace, "kind">;
type Unit = { id: string; number: string };
const place = (view: Place, unit: Unit) => (view.kind === "building" ? { label: unit.number, href: `/locations/units/${unit.id}` } : null);

export const serviceEvent = (r: { id: string; code: string; serviceName: string; status: string; startsAt: Date; residentName: string; unit: Unit }, view: Place): HistoryEvent => ({
    id: `services:${r.id}:request`,
    type: "service",
    kind: "ordered",
    at: r.startsAt.toISOString(),
    title: r.serviceName,
    code: r.code,
    href: `/service-requests/${r.id}`,
    status: r.status,
    place: place(view, r.unit),
    who: r.residentName,
});

export const inspectionEvent = (r: { id: string; code: string; kind: "MOVE_IN" | "MOVE_OUT"; status: string; createdAt: Date; closedAt: Date | null; residentName: string; unit: Unit }, view: Place): HistoryEvent => ({
    id: `services:${r.id}:inspection`,
    type: "inspection",
    kind: "created",
    at: r.createdAt.toISOString(),
    endAt: r.closedAt?.toISOString() ?? null,
    title: r.kind === "MOVE_IN" ? "Move-in form" : "Move-out form",
    code: r.code,
    href: `/inspections/${r.id}`,
    status: r.status,
    place: place(view, r.unit),
    who: r.residentName,
});

@Injectable()
export class ServiceHistorySource implements HistorySource, OnModuleInit {
    readonly key = "services";
    readonly module = "services";
    readonly types = ["service", "inspection"] as const;

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: HistoryRegistry,
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async collect(ctx: HistoryContext): Promise<HistorySourceResult> {
        const where = { companyId: ctx.place.companyId, buildingId: ctx.place.buildingId, ...(ctx.place.unitId ? { unitId: ctx.place.unitId } : {}) };
        // Status filter: only this record's own statuses (none of them → no events)
        const pick = <S extends string>(all: readonly S[]) => (ctx.status ? all.filter((s) => ctx.status!.includes(s)) : [...all]);
        const take = ctx.limit + 1;
        const unit = { select: { id: true, number: true } } as const;

        const [requests, forms] = await Promise.all([
            actorCan(ctx.actor, "service-requests.view") && wantsType(ctx, "service")
                ? this.prisma.serviceRequest.findMany({ where: { AND: [{ ...where, startsAt: ctx.range, status: { in: pick(REQUEST_STATUSES) as ServiceRequestStatus[] } }, requestScope(ctx.actor.scope)] }, orderBy: [{ startsAt: "desc" }, { id: "desc" }], take, include: { unit } })
                : [],
            actorCan(ctx.actor, "inspections.view") && wantsType(ctx, "inspection")
                ? this.prisma.inspection.findMany({ where: { AND: [{ ...where, createdAt: ctx.range, status: { in: pick(INSPECTION_STATUSES) as InspectionStatus[] } }, inspectionScope(ctx.actor.scope)] }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take, include: { unit } })
                : [],
        ]);
        return { events: [...requests.map((r) => serviceEvent(r, ctx.place)), ...forms.map((r) => inspectionEvent(r, ctx.place))], more: requests.length > ctx.limit || forms.length > ctx.limit };
    }
}
