/**
 * File: src/maintenance/work-orders/work-orders.service.ts
 * Purpose: Work orders (Maintenance module). Every read and write goes through the role's data scope
 *          (DataScopeService: all / assigned buildings / own = assigned to my staff record → 404 outside).
 *          Rules:
 *          - number WO-000001 generated here (withCodeRetry)
 *          - company work-order settings (SettingsService.getSetting) decide required / disabled fields
 *            (disabled = not saved on create, kept as is on edit), auto-assign the creator, labor costs
 *            on completion, typed signature on close
 *          - place via UnitsService.assertPlace; the asset must be in that building; category of type
 *            WORK_ORDER; assignees = ACTIVE staff; requester = a resident OR a typed name
 *          - status flow from work-order-status.ts; CLOSED needs work-orders.approve; CLOSED / CANCELLED
 *            are final (no edits); delete only OPEN / CANCELLED
 *          - asset automation: AssetsService.refreshStatus in the same transaction (logged in the activity)
 *          - every change writes WorkOrderActivity rows (the timeline)
 *          - a work order converted from a work request — or from a DLP defect (Step 36) — can't be deleted (409 → cancel it)
 *          - checklist (WorkOrderTask, copied from a PPM plan): tick / untick while not finished;
 *            COMPLETED needs every item ticked (400)
 *          - createFromPlan(): the PPM generator's way in (no user, actor "System", no settings rules —
 *            the plan was validated when it was saved); a PPM work order may list several assets (ppmAssets)
 *          - vendor (external contractor) follows the "vendor" setting like the other fields; only an ACTIVE
 *            vendor can be newly chosen (an old one that became inactive stays on edit)
 *          - parts used: issue (ISSUE movement, cost frozen on the line) / return (RETURN movement, back to the
 *            same store) only while OPEN / IN_PROGRESS / ON_HOLD (409); stock never below 0 (StockService, 409);
 *            CANCELLED returns everything still issued automatically (same transaction, timeline note);
 *            a work order with parts history can't be deleted (409 → keep it cancelled)
 *          - parts cost = Σ (issued − returned) × cost at issue; total cost = labor cost + parts cost
 *          - list filters (status, overdue, due today, completed this month, checklist…) are built ONCE by
 *            workOrderListWhere() — the dashboard counts with the same function, so its numbers equal the list
 *          - audit log (core AuditService, same transaction): create (PPM ones as System), edit (changed fields),
 *            assignees (ASSIGN), status changes, delete. Part issues / returns are audited once, by StockService.
 *            Comments and checklist ticks stay in the timeline only. Photos: WorkOrderPhotosService (Step 29).
 *          - completing: notes, every checklist item ticked and — setting requireAfterPhotoOnComplete — at least
 *            one AFTER photo (completionProblem in work-order-status.ts, 400)
 *          - delete removes the stored photo files after the transaction commits
 *          - tenant appointments (Step 35, AppointmentsService): a PPM work order of a "needs a tenant appointment" plan
 *            gets a TO_BOOK visit (createFromPlan); COMPLETED / CANCELLED closes the open visit (same transaction, written
 *            in the status change's audit row); list / detail rows carry `visit` (the open one) for the "Visit" chip
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, WorkOrderActivityType } from "../../generated/prisma/client.js";
import { withNameLabel, withPlaceLabel } from "../../audit/audit-labels.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY, SYSTEM_ACTOR } from "../../audit/audit.types.js";
import { actorCan, allowsBuilding, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { zonedMidnight } from "../../common/time-zone.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { NotificationService } from "../../notifications/notification.service.js";
import { requestNotice } from "../work-requests/request-notice.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { workOrderScopeFilter } from "./work-order-scope.js";
import type { SettingValue } from "../../settings/settings.registry.js";
import { SettingsService } from "../../settings/settings.service.js";
import { AppointmentsService } from "../appointments/appointments.service.js";
import { AssetsService } from "../assets/assets.service.js";
import type { IssuePartDto, ReturnPartDto } from "../parts/part.schema.js";
import { formatQuantity, lineCost, quantityError, returnable, round2 } from "../parts/stock-math.js";
import { StockService, type StockActor } from "../parts/stock.service.js";
import type { CommentDto, StatusChangeDto, WorkOrderDto, WorkOrderFilterDto } from "./work-order.schema.js";
import { canMove, completionProblem, FINAL_STATUSES, moveError, OPEN_STATUSES, STATUS_LABEL } from "./work-order-status.js";

type WorkOrderSettings = SettingValue<"work-orders">;

// One work order made by the PPM generator (PpmGeneratorService)
export type PlanWorkOrderInput = {
    companyId: string;
    ppmPlanId: string;
    planNumber: string;
    ppmKey: string; // "<planId>:<due date>:<assetId|->"
    title: string;
    description: string | null;
    categoryId: string | null; // WORK_ORDER category of the plan
    priority: Prisma.WorkOrderCreateInput["priority"];
    buildingId: string;
    levelId: string | null;
    unitId: string | null;
    assetId: string | null; // PER_ASSET mode (or a SINGLE plan with one asset)
    ppmAssetIds: string[]; // SINGLE mode: every asset of the plan
    dueDate: Date;
    estimatedMinutes: number | null;
    assignees: { id: string; name: string }[];
    tasks: string[];
    previousOpen: string | null; // number of the plan's previous work order that is still open
    notes: string[]; // extra timeline lines ("No active staff with the skill HVAC…")
    needsAppointment: boolean; // the plan's "needs a tenant appointment" (Step 35) → a TO_BOOK visit when someone lives there
};

// Names read back for list and detail
const LIST_INCLUDE = {
    category: { select: { name: true, color: true } },
    building: { select: { name: true, code: true } },
    level: { select: { name: true } },
    unit: { select: { number: true } },
    asset: { select: { assetCode: true, name: true, status: true } },
    requester: { select: { name: true } },
    createdBy: { select: { name: true } },
    closedBy: { select: { name: true } },
    assignees: { select: { id: true, name: true, employeeId: true }, orderBy: { name: "asc" } },
    request: { select: { id: true, requestNumber: true } }, // converted from this work request
    ppmPlan: { select: { id: true, planNumber: true, title: true } }, // generated from this PPM plan
    ppmAssets: { select: { id: true, assetCode: true, name: true }, orderBy: { assetCode: "asc" } }, // SINGLE-mode PPM work order
    vendor: { select: { id: true, vendorCode: true, name: true } }, // external contractor
    parts: { select: { quantity: true, returnedQuantity: true, unitCost: true } }, // → parts cost
    // The open tenant visit, if any (Step 35: "Visit" chip, start warning)
    appointments: { where: { closedAt: null }, take: 1, select: { id: true, status: true, startsAt: true, endsAt: true, changeRequested: true } },
    _count: { select: { tasks: true } },
} satisfies Prisma.WorkOrderInclude;

// "Parts used" lines on the detail page
const PART_LINE_SELECT = {
    id: true,
    quantity: true,
    returnedQuantity: true,
    unitCost: true,
    issuedAt: true,
    issuedByName: true,
    storeId: true,
    store: { select: { name: true } },
    part: { select: { id: true, partCode: true, name: true, unit: true } },
} satisfies Prisma.WorkOrderPartSelect;

// Photos on the detail page (the file itself comes from GET /work-orders/:id/photos/:photoId)
const PHOTO_SELECT = { id: true, kind: true, fileName: true, mimeType: true, size: true, uploadedById: true, uploadedByName: true, createdAt: true } satisfies Prisma.WorkOrderPhotoSelect;

// The work order as it is now (for the rules and the "what changed" message)
const CURRENT_SELECT = {
    id: true,
    companyId: true,
    woNumber: true,
    status: true,
    title: true,
    description: true,
    categoryId: true,
    priority: true,
    buildingId: true,
    levelId: true,
    unitId: true,
    assetId: true,
    dueDate: true,
    requesterResidentId: true,
    requesterName: true,
    vendorId: true,
    startedAt: true,
    assignees: { select: { id: true, name: true } },
    ppmAssets: { select: { id: true } },
} satisfies Prisma.WorkOrderSelect;
type CurrentWorkOrder = Prisma.WorkOrderGetPayload<{ select: typeof CURRENT_SELECT }>;

// Settings field key → label used in messages (image, files, tasks don't exist yet → ignored)
const FIELD_LABEL = { description: "Description", category: "Category", priority: "Priority", asset: "Asset", dueDate: "Due date", requester: "Requester", vendor: "Vendor" } as const;
type FieldKey = keyof typeof FIELD_LABEL;

// The 7 settings-controlled values after the field rules
type FieldValues = {
    description: string | null;
    categoryId: string | null;
    priority: NonNullable<WorkOrderDto["priority"]> | null;
    assetId: string | null;
    dueDate: Date | null;
    requesterResidentId: string | null;
    requesterName: string | null;
    vendorId: string | null;
};

// Issuing / returning parts is allowed only while the work is not finished
const PARTS_STATUSES = ["OPEN", "IN_PROGRESS", "ON_HOLD"] as const;

// "2026-03-01" → Date; empty → null
const toDate = (d?: string | null) => (d ? new Date(d) : null);
const sameDay = (a: Date | null, b: Date | null) => (a?.toISOString().slice(0, 10) ?? null) === (b?.toISOString().slice(0, 10) ?? null);

// The work-order data-scope filter lives in work-order-scope.ts (no circular import with AssetsService);
// re-exported here so the existing callers (parts, reports, dashboard) keep their import
export { workOrderScopeFilter };

// The company's clock for the list filters: today (UTC-midnight date) and the instant this month started (time zone)
export type WorkOrderClock = { today: Date; monthStart: Date };

// List filters → Prisma "where" (without company and scope). Used by findAll AND the dashboard (same numbers).
// Overdue = due before today and still open; due today = due today and still open (company time zone).
export function workOrderListWhere(filter: Partial<WorkOrderFilterDto>, clock: WorkOrderClock): Prisma.WorkOrderWhereInput[] {
    const search = filter.search;
    return [
        filter.status ? { status: { in: filter.status } } : {},
        filter.priority ? { priority: filter.priority } : {},
        filter.categoryId ? { categoryId: filter.categoryId } : {},
        filter.buildingId ? { buildingId: filter.buildingId } : {},
        filter.unitId ? { unitId: filter.unitId } : {},
        // An asset's work orders: its own, and SINGLE-mode PPM work orders listing it
        filter.assetId ? { OR: [{ assetId: filter.assetId }, { ppmAssets: { some: { id: filter.assetId } } }] } : {},
        filter.source === "ppm" ? { ppmPlanId: { not: null } } : filter.source === "manual" ? { ppmPlanId: null } : {},
        filter.ppmPlanId ? { ppmPlanId: filter.ppmPlanId } : {},
        filter.vendorId ? { vendorId: filter.vendorId } : {},
        filter.assigneeId ? { assignees: { some: { id: filter.assigneeId } } } : {},
        filter.overdue === "true" ? { dueDate: { lt: clock.today }, status: { in: OPEN_STATUSES } } : {},
        filter.due === "today" ? { dueDate: clock.today, status: { in: OPEN_STATUSES } } : {},
        filter.completed === "month" ? { completedAt: { gte: clock.monthStart }, status: { in: ["COMPLETED", "CLOSED"] } } : {},
        filter.checklist === "open" ? { tasks: { some: { done: false } }, status: { in: OPEN_STATUSES } } : {},
        search ? { OR: [{ title: { contains: search, mode: "insensitive" } }, { woNumber: { contains: search, mode: "insensitive" } }] } : {},
    ];
}

@Injectable()
export class WorkOrdersService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // core: place rules
        private readonly settings: SettingsService, // core: work-order + general settings
        private readonly scopes: DataScopeService, // core: data scope
        private readonly assets: AssetsService, // same module: Under Maintenance automation
        private readonly stock: StockService, // same module: parts issued / returned
        private readonly audit: AuditService, // core audit log
        private readonly storage: StorageService, // core: photo files (removed after a delete)
        private readonly appointments: AppointmentsService, // same module: tenant visits (Step 35)
        private readonly notifications: NotificationService, // core: "the work is done" to the requester (Step 44)
    ) { }

    // ---------- Read ----------

    // Work orders in the user's scope, with filters
    async findAll(companyCode: string, userId: string, filter: WorkOrderFilterDto) {
        const actor = await this.scopes.actor(userId);
        const clock = await this.clock(companyCode);

        const rows = await this.prisma.workOrder.findMany({
            where: { AND: [{ company: { code: companyCode } }, workOrderScopeFilter(actor.scope), ...workOrderListWhere(filter, clock)] },
            orderBy: { woNumber: "desc" },
            include: LIST_INCLUDE,
        });
        return rows.map((r) => flatten(r, clock.today));
    }

    // The company's clock for the list filters (also used by the dashboard)
    async clock(companyCode: string): Promise<WorkOrderClock> {
        const { timezone } = await this.settings.getSetting(companyCode, "general");
        const today = await this.today(companyCode);
        return { today, monthStart: zonedMidnight(`${today.toISOString().slice(0, 7)}-01`, timezone) };
    }

    // One work order with its timeline; 404 if missing, another company's or outside the scope
    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const row = await this.prisma.workOrder.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, workOrderScopeFilter(actor.scope)] },
            include: {
                ...LIST_INCLUDE,
                activity: { orderBy: { createdAt: "asc" }, select: { id: true, type: true, message: true, actorName: true, createdAt: true } },
                tasks: { orderBy: { sortOrder: "asc" }, select: { id: true, title: true, done: true, doneAt: true, doneByName: true } },
                parts: { orderBy: { issuedAt: "asc" }, select: PART_LINE_SELECT },
                photos: { orderBy: { createdAt: "asc" }, select: PHOTO_SELECT }, // before / after / other (Step 29)
                // Converted from a request → its photos too (read-only, "From request")
                request: { select: { id: true, requestNumber: true, photos: { orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true } } } },
                // Converted from a DLP defect (Step 36): "From defect DEF-…" (back-charge = the contractor pays)
                defect: { select: { id: true, defectNumber: true, backCharge: true } },
            },
        });
        if (!row) throw new NotFoundException("Work order not found");
        // "Parts used" lines with numbers, what can still come back, and the cost still used
        const parts = row.parts.map(({ store, ...l }) => {
            const line = { quantity: Number(l.quantity), returnedQuantity: Number(l.returnedQuantity), unitCost: Number(l.unitCost) };
            return { ...l, ...line, storeName: store.name, returnable: returnable(line), cost: lineCost(line) };
        });
        return { ...flatten(row, await this.today(companyCode)), parts };
    }

    // Parts that can be issued now: ACTIVE parts with stock in ACTIVE stores (work-orders.edit, in scope)
    async partsOptions(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        await this.findVisible(companyCode, actor, id);
        const parts = await this.prisma.part.findMany({
            where: { company: { code: companyCode }, status: "ACTIVE", stock: { some: { quantity: { gt: 0 }, store: { status: "ACTIVE" } } } },
            orderBy: { partCode: "asc" },
            select: {
                id: true,
                partCode: true,
                name: true,
                unit: true,
                unitCost: true,
                stock: { where: { quantity: { gt: 0 }, store: { status: "ACTIVE" } }, orderBy: { store: { name: "asc" } }, select: { storeId: true, quantity: true, store: { select: { name: true } } } },
            },
        });
        return parts.map(({ stock, ...p }) => ({
            ...p,
            unitCost: Number(p.unitCost),
            stock: stock.map((s) => ({ storeId: s.storeId, storeName: s.store.name, quantity: Number(s.quantity) })),
        }));
    }

    // Everything the Add / Edit form needs, limited to the user's scope (a technician has no
    // buildings.view / staff.view / categories.view, so the form can't use those routes).
    // TODO: replace big lists in form-options (assets, residents) with search endpoints (async pickers)
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const company = { company: { code: companyCode } };
        // "assigned" → only the admin's buildings
        const inBuildings = actor.scope.kind === "assigned" ? { buildingId: { in: actor.scope.buildingIds } } : {};
        const buildingIds = actor.scope.kind === "assigned" ? { id: { in: actor.scope.buildingIds } } : {};

        const [settings, buildings, levels, units, staff, categories, assets, residents, vendors] = await Promise.all([
            this.settings.getSetting(companyCode, "work-orders"),
            this.prisma.building.findMany({ where: { ...company, ...buildingIds }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
            this.prisma.level.findMany({
                where: { ...company, ...inBuildings },
                orderBy: { sortOrder: "desc" },
                select: { id: true, buildingId: true, code: true, name: true, sortOrder: true },
            }),
            this.prisma.unit.findMany({
                where: { ...company, ...inBuildings },
                orderBy: { number: "asc" },
                select: { id: true, buildingId: true, levelId: true, number: true, category: true, type: true },
            }),
            this.prisma.staff.findMany({
                where: { ...company, status: "ACTIVE" },
                orderBy: { name: "asc" },
                select: { id: true, employeeId: true, name: true, jobTitle: true, skills: true },
            }),
            this.prisma.category.findMany({ where: { ...company, type: "WORK_ORDER" }, orderBy: { name: "asc" }, select: { id: true, name: true, color: true } }),
            this.prisma.asset.findMany({
                where: { ...company, ...inBuildings, status: { not: "DISPOSED" } },
                orderBy: { assetCode: "asc" },
                select: { id: true, assetCode: true, name: true, buildingId: true, levelId: true, unitId: true, status: true },
            }),
            // Only ACTIVE residents (people living there now)
            this.prisma.resident.findMany({
                where: { ...company, ...inBuildings, status: "ACTIVE" },
                orderBy: { name: "asc" },
                select: { id: true, name: true, buildingId: true, unitId: true, unit: { select: { number: true } } },
            }),
            // ACTIVE vendors + their services (the form puts the ones matching the category first)
            this.prisma.vendor.findMany({
                where: { ...company, status: "ACTIVE" },
                orderBy: { name: "asc" },
                select: { id: true, vendorCode: true, name: true, services: { select: { id: true } } },
            }),
        ]);

        return {
            settings,
            myStaffId: actor.staffId,
            buildings,
            levels,
            units,
            staff,
            categories,
            assets,
            residents: residents.map(({ unit, ...r }) => ({ ...r, unitNumber: unit.number })),
            vendors: vendors.map(({ services, ...v }) => ({ ...v, serviceIds: services.map((s) => s.id) })),
        };
    }

    // ---------- Write ----------

    // New work order (OPEN) with the next WO number.
    // afterCreate runs inside the same transaction (WorkRequestsService: link + mark the request CONVERTED).
    async create(
        companyCode: string,
        userId: string,
        dto: WorkOrderDto,
        afterCreate?: (tx: Prisma.TransactionClient, created: { id: string; woNumber: string }, log: (message: string) => Promise<unknown>) => Promise<void>,
    ) {
        const actor = await this.scopes.actor(userId);
        const settings = await this.settings.getSetting(companyCode, "work-orders");
        const fields = applyFieldRules(settings, dto);
        const place = await this.units.assertPlace(companyCode, dto);
        if (!allowsBuilding(actor.scope, place.buildingId)) throw new BadRequestException("You can only use your own buildings");

        // Setting: the creator (if they are staff) is assigned automatically
        const assigneeIds = new Set(dto.assigneeIds);
        if (settings.autoAssignCreator && actor.staffId) assigneeIds.add(actor.staffId);
        const staff = await this.assertRelations(companyCode, place.buildingId, fields, [...assigneeIds]);

        // The number is read again on the retry, so a double click gets the next number instead of an error
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const used = await tx.workOrder.findMany({ where: { companyId: place.companyId }, select: { woNumber: true } });
                const created = await tx.workOrder.create({
                    data: {
                        ...fields,
                        companyId: place.companyId,
                        woNumber: nextCode("WO-", 6, used.map((w) => w.woNumber)),
                        title: dto.title,
                        buildingId: place.buildingId,
                        levelId: place.levelId,
                        unitId: place.unitId,
                        createdById: actor.userId,
                        assignees: { connect: [...assigneeIds].map((id) => ({ id })) },
                    },
                    select: { id: true, woNumber: true },
                });
                await this.log(tx, created.id, actor, "CREATED", `Created ${created.woNumber}`);
                if (staff.length) await this.log(tx, created.id, actor, "ASSIGNED", `Assigned to ${staff.map((s) => s.name).join(", ")}`);
                await this.audit.log(tx, {
                    companyId: place.companyId,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.workOrder,
                    entityId: created.id,
                    entityCode: created.woNumber,
                    summary: `Created work order ${created.woNumber}: ${dto.title}${staff.length ? ` — assigned to ${staff.map((s) => s.name).join(", ")}` : ""}`,
                    places: [place],
                });
                if (afterCreate) await afterCreate(tx, created, (message) => this.log(tx, created.id, actor, "UPDATED", message));
                // TODO (notifications): tell the assignees
                return created;
            }),
        );
    }

    // Edits the details (never the status — that's POST /:id/status). Not CLOSED / CANCELLED.
    async update(companyCode: string, userId: string, id: string, dto: WorkOrderDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (FINAL_STATUSES.includes(current.status)) throw new ConflictException(`${STATUS_LABEL[current.status]} work orders can't be edited`);

        const settings = await this.settings.getSetting(companyCode, "work-orders");
        const fields = applyFieldRules(settings, dto, current);
        const place = await this.units.assertPlace(companyCode, dto);
        if (!allowsBuilding(actor.scope, place.buildingId)) throw new BadRequestException("You can only use your own buildings");
        const staff = await this.assertRelations(companyCode, place.buildingId, fields, dto.assigneeIds, current.vendorId);

        // What changed (for the timeline)
        const changed = changedFields(current, { ...fields, title: dto.title, buildingId: place.buildingId, levelId: place.levelId, unitId: place.unitId });
        const before = new Set(current.assignees.map((a) => a.id));
        const after = new Set(dto.assigneeIds);
        const added = staff.filter((s) => !before.has(s.id)).map((s) => s.name);
        const removed = current.assignees.filter((a) => !after.has(a.id)).map((a) => a.name);

        // Audit: changed fields with readable values (place, category, asset, vendor, requester)
        const nextPlace = { buildingId: place.buildingId, levelId: place.levelId, unitId: place.unitId };
        const auditChanges = diffChanges(current, { ...fields, title: dto.title, ...nextPlace });
        await withPlaceLabel(this.prisma, auditChanges, current, nextPlace);
        await withNameLabel(auditChanges, "categoryId", "category", async (cid) => (await this.prisma.category.findUnique({ where: { id: cid }, select: { name: true } }))?.name);
        await withNameLabel(auditChanges, "assetId", "asset", async (aid) => (await this.prisma.asset.findUnique({ where: { id: aid }, select: { assetCode: true } }))?.assetCode);
        await withNameLabel(auditChanges, "vendorId", "vendor", async (vid) => (await this.prisma.vendor.findUnique({ where: { id: vid }, select: { name: true } }))?.name);
        await withNameLabel(auditChanges, "requesterResidentId", "requester", async (rid) => (await this.prisma.resident.findUnique({ where: { id: rid }, select: { name: true } }))?.name);

        await this.prisma.$transaction(async (tx) => {
            await tx.workOrder.update({
                where: { id },
                data: {
                    ...fields,
                    title: dto.title,
                    buildingId: place.buildingId,
                    levelId: place.levelId,
                    unitId: place.unitId,
                    assignees: { set: [...after].map((a) => ({ id: a })) },
                },
            });
            if (changed.length) await this.log(tx, id, actor, "UPDATED", `Changed ${changed.join(", ")}`);
            if (added.length || removed.length) {
                const parts = [added.length ? `Added ${added.join(", ")}` : "", removed.length ? `Removed ${removed.join(", ")}` : ""].filter(Boolean);
                await this.log(tx, id, actor, "ASSIGNED", parts.join("; "));
                await this.audit.log(tx, {
                    action: "ASSIGN",
                    entityType: AUDIT_ENTITY.workOrder,
                    entityId: id,
                    entityCode: current.woNumber,
                    summary: `${current.woNumber}: ${parts.join("; ")}`,
                    changes: { assignees: { from: current.assignees.map((a) => a.name).sort(), to: staff.map((s) => s.name).sort() } },
                    places: [nextPlace],
                });
            }
            if (Object.keys(auditChanges).length) {
                await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.workOrder, entityId: id, entityCode: current.woNumber, summary: `Edited work order ${current.woNumber}`, changes: auditChanges, places: [current, nextPlace] });
            }
            // A different asset on a busy work order: free the old one, mark the new one
            await this.logAssetChanges(tx, id, await this.assets.refreshStatus(tx, [current.assetId, fields.assetId]));
        });
        return { ok: true };
    }

    // Status change along the flow (400 otherwise). CLOSED needs work-orders.approve (403).
    async changeStatus(companyCode: string, userId: string, id: string, dto: StatusChangeDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        const from = current.status;
        const to = dto.status;

        if (!canMove(from, to)) throw new BadRequestException(moveError(from, to));
        if (to === "CLOSED" && !actorCan(actor, "work-orders.approve")) {
            throw new ForbiddenException("Closing (approving) a work order needs the work-orders.approve permission");
        }

        const settings = await this.settings.getSetting(companyCode, "work-orders");
        const notes = dto.notes?.trim() || null;
        const data: Prisma.WorkOrderUncheckedUpdateInput = { status: to };

        if (to === "IN_PROGRESS") {
            if (!current.startedAt) data.startedAt = new Date();
            if (from === "COMPLETED") data.completedAt = null; // reopened
        }
        if (to === "COMPLETED") {
            // Notes, every checklist item ticked, and (setting) an after photo — rules in work-order-status.ts
            const [openTasks, afterPhotos] = await Promise.all([
                this.prisma.workOrderTask.count({ where: { workOrderId: id, done: false } }),
                this.prisma.workOrderPhoto.count({ where: { workOrderId: id, kind: "AFTER" } }),
            ]);
            const problem = completionProblem({ notes, openTasks, afterPhotos, requireAfterPhoto: settings.requireAfterPhotoOnComplete });
            if (problem) throw new BadRequestException(problem);
            data.completionNotes = notes;
            data.completedAt = new Date();
            // Setting: labor time and cost are saved only when labor costs are on
            if (settings.includeLaborCosts) {
                data.laborHours = dto.laborHours ?? null;
                data.laborCost = dto.laborCost ?? null;
            }
        }
        if (to === "CLOSED") {
            const signature = dto.signatureName?.trim() || null;
            if (settings.requireSignatureOnClose && !signature) {
                throw new BadRequestException("Type the name of the person signing to close the work order");
            }
            data.signatureName = signature;
            data.closedAt = new Date();
            data.closedById = actor.userId;
        }

        // Completed / cancelled → the open tenant visit ends too (needs the company's day and time zone)
        const closing = to === "COMPLETED" || to === "CANCELLED" ? to : null;
        const tz = closing ? (await this.settings.getSetting(companyCode, "general")).timezone : "";
        const todayIso = closing ? (await this.today(companyCode)).toISOString().slice(0, 10) : "";

        await this.prisma.$transaction(async (tx) => {
            await tx.workOrder.update({ where: { id }, data });
            await this.log(tx, id, actor, "STATUS_CHANGED", `${STATUS_LABEL[from]} → ${STATUS_LABEL[to]}${notes ? `: ${notes}` : ""}`);
            const visit = closing ? await this.appointments.closeWithWorkOrder(tx, { workOrderId: id, companyId: current.companyId, to: closing, tz, todayIso }) : null;
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.workOrder,
                entityId: id,
                entityCode: current.woNumber,
                summary: `${current.woNumber}: ${STATUS_LABEL[from]} → ${STATUS_LABEL[to]}${notes ? ` — ${notes}` : ""}${visit ? ` (tenant visit ${visit.to === "DONE" ? "done" : "cancelled"})` : ""}`,
                changes: { status: { from, to }, ...(visit ? { appointment: visit } : {}) },
                places: [current],
            });
            // Cancelled → every part still issued goes back to its store (RETURN movements, same transaction)
            if (to === "CANCELLED") await this.returnAllParts(tx, current, actor);
            // In progress → asset Under Maintenance; nothing busy left → asset Active again (PPM: every listed asset)
            await this.logAssetChanges(tx, id, await this.assets.refreshStatus(tx, [current.assetId, ...current.ppmAssets.map((a) => a.id)]));
            // It came from a work request → the person who sent it hears that it is done
            if (to === "COMPLETED") {
                const request = await tx.workRequest.findFirst({ where: { workOrderId: id }, select: { id: true, companyId: true, requestNumber: true, title: true, requesterResidentId: true, requestedById: true } });
                const notice = request && requestNotice(request, "done");
                if (notice) await this.notifications.notify(tx, notice);
            }
        });
        // TODO (notifications): notifyRequesterOnUpdates, notifyRequesterOnComplete (the settings), notifyOnClosedUpdates, notifyDueBefore
        return { ok: true };
    }

    // Comment in the timeline (work-orders.view is enough — the scope decides which work orders)
    async addComment(companyCode: string, userId: string, id: string, dto: CommentDto) {
        const actor = await this.scopes.actor(userId);
        await this.findVisible(companyCode, actor, id);
        await this.log(this.prisma, id, actor, "COMMENT", dto.message);
        return { ok: true };
    }

    // Ticks / unticks one checklist item (work-orders.edit, in scope). Not on finished work orders (409).
    async setTask(companyCode: string, userId: string, id: string, taskId: string, done: boolean) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (!OPEN_STATUSES.includes(current.status)) {
            throw new ConflictException(`The checklist of a ${STATUS_LABEL[current.status].toLowerCase()} work order can't be changed`);
        }
        const task = await this.prisma.workOrderTask.findFirst({ where: { id: taskId, workOrderId: id }, select: { id: true } });
        if (!task) throw new NotFoundException("Checklist item not found");

        await this.prisma.workOrderTask.update({
            where: { id: taskId },
            data: done ? { done: true, doneAt: new Date(), doneById: actor.userId, doneByName: actor.name } : { done: false, doneAt: null, doneById: null, doneByName: null },
        });
        return { ok: true };
    }

    // PPM generator: one work order inside the generator's transaction (actor "System").
    // The plan was validated when it was saved; ppmKey (unique) stops a second work order for the same occurrence.
    async createFromPlan(tx: Prisma.TransactionClient, input: PlanWorkOrderInput) {
        const used = await tx.workOrder.findMany({ where: { companyId: input.companyId }, select: { woNumber: true } });
        const created = await tx.workOrder.create({
            data: {
                companyId: input.companyId,
                woNumber: nextCode("WO-", 6, used.map((w) => w.woNumber)),
                title: input.title,
                description: input.description,
                categoryId: input.categoryId,
                priority: input.priority,
                buildingId: input.buildingId,
                levelId: input.levelId,
                unitId: input.unitId,
                assetId: input.assetId,
                dueDate: input.dueDate,
                estimatedMinutes: input.estimatedMinutes,
                ppmPlanId: input.ppmPlanId,
                ppmKey: input.ppmKey,
                ppmPreviousOpen: input.previousOpen !== null,
                ppmAssets: { connect: input.ppmAssetIds.map((a) => ({ id: a })) },
                assignees: { connect: input.assignees.map((a) => ({ id: a.id })) },
                tasks: { create: input.tasks.map((title, sortOrder) => ({ title, sortOrder })) },
            },
            select: { id: true, woNumber: true },
        });
        await this.log(tx, created.id, null, "CREATED", `Created ${created.woNumber} from PPM plan ${input.planNumber} (due ${input.dueDate.toISOString().slice(0, 10)})`);
        if (input.assignees.length) await this.log(tx, created.id, null, "ASSIGNED", `Assigned to ${input.assignees.map((a) => a.name).join(", ")}`);
        if (input.previousOpen) await this.log(tx, created.id, null, "UPDATED", `Previous PPM work order ${input.previousOpen} is still open`);
        for (const note of input.notes) await this.log(tx, created.id, null, "UPDATED", note);
        // "Needs a tenant appointment": a TO_BOOK visit with the unit's resident, or a note when the unit is empty
        const visit = input.needsAppointment ? await this.appointments.openForPlan(tx, { companyId: input.companyId, workOrderId: created.id, buildingId: input.buildingId, unitId: input.unitId }) : null;
        if (visit) await this.log(tx, created.id, null, "UPDATED", visit.note);
        // No request here (scheduler) → the System actor is passed explicitly
        await this.audit.log(tx, {
            companyId: input.companyId,
            actor: SYSTEM_ACTOR,
            action: "CREATE",
            entityType: AUDIT_ENTITY.workOrder,
            entityId: created.id,
            entityCode: created.woNumber,
            summary: `Created work order ${created.woNumber} from PPM plan ${input.planNumber} (due ${input.dueDate.toISOString().slice(0, 10)})${visit ? ` — ${visit.note}` : ""}`,
            ...(visit?.created ? { changes: { appointment: { from: null, to: "TO_BOOK" } } } : {}),
            places: [input],
        });
        return created;
    }

    // ---------- Parts used ----------

    // Issues a part from a store: a "Parts used" line (cost frozen now) + an ISSUE movement, one transaction.
    // Not enough stock → 409 "Only 3 pcs left in Main Store" (StockService).
    async issuePart(companyCode: string, userId: string, id: string, dto: IssuePartDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertPartsOpen(current);

        const part = await this.prisma.part.findFirst({
            where: { id: dto.partId, companyId: current.companyId },
            select: { id: true, partCode: true, name: true, unit: true, unitCost: true, status: true },
        });
        if (!part) throw new BadRequestException("Part not found in your company");
        if (part.status !== "ACTIVE") throw new BadRequestException(`${part.partCode} is inactive`);
        const error = quantityError(dto.quantity, part.unit);
        if (error) throw new BadRequestException(error);

        return this.prisma.$transaction(async (tx) => {
            const line = await tx.workOrderPart.create({
                data: {
                    companyId: current.companyId,
                    workOrderId: id,
                    partId: part.id,
                    storeId: dto.storeId,
                    quantity: dto.quantity,
                    unitCost: part.unitCost,
                    issuedById: actor.userId,
                    issuedByName: actor.name,
                },
                select: { id: true },
            });
            const moved = await this.stock.move(tx, {
                companyId: current.companyId,
                part,
                move: { type: "ISSUE", storeId: dto.storeId, quantity: dto.quantity },
                unitCost: Number(part.unitCost),
                workOrderId: id,
                workOrderPartId: line.id,
                workOrderCode: current.woNumber,
                actor: stockActor(actor),
            });
            await this.log(tx, id, actor, "UPDATED", `Issued ${formatQuantity(dto.quantity, part.unit)} ${part.partCode} ${part.name} from ${moved.storeName}`);
            return { ok: true, lineId: line.id };
        });
    }

    // Returns all or part of a line to the store it came from (RETURN movement, same cost as the issue)
    async returnPart(companyCode: string, userId: string, id: string, lineId: string, dto: ReturnPartDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertPartsOpen(current);

        const line = await this.prisma.workOrderPart.findFirst({
            where: { id: lineId, workOrderId: id },
            select: { id: true, storeId: true, quantity: true, returnedQuantity: true, unitCost: true, part: { select: { id: true, partCode: true, name: true, unit: true } } },
        });
        if (!line) throw new NotFoundException("Part line not found");
        const error = quantityError(dto.quantity, line.part.unit);
        if (error) throw new BadRequestException(error);
        const issued = Number(line.quantity);
        const left = returnable({ quantity: issued, returnedQuantity: Number(line.returnedQuantity) });
        const tooMuch = () => new ConflictException(left > 0 ? `Only ${formatQuantity(left, line.part.unit)} can be returned` : "Everything on this line was already returned");
        if (dto.quantity > left) throw tooMuch();

        return this.prisma.$transaction(async (tx) => {
            // Conditional: a second return at the same moment can't push "returned" above "issued"
            const done = await tx.workOrderPart.updateMany({
                where: { id: lineId, returnedQuantity: { lte: round2(issued - dto.quantity) } },
                data: { returnedQuantity: { increment: dto.quantity } },
            });
            if (done.count === 0) throw tooMuch();
            const moved = await this.stock.move(tx, {
                companyId: current.companyId,
                part: line.part,
                move: { type: "RETURN", storeId: line.storeId, quantity: dto.quantity },
                unitCost: Number(line.unitCost),
                workOrderId: id,
                workOrderPartId: line.id,
                workOrderCode: current.woNumber,
                actor: stockActor(actor),
            });
            await this.log(tx, id, actor, "UPDATED", `Returned ${formatQuantity(dto.quantity, line.part.unit)} ${line.part.partCode} ${line.part.name} to ${moved.storeName}`);
            return { ok: true };
        });
    }

    // Only OPEN or CANCELLED work orders can be deleted (the others have real work in them)
    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (current.status !== "OPEN" && current.status !== "CANCELLED") {
            throw new ConflictException(`Only open or cancelled work orders can be deleted — cancel ${current.woNumber} first`);
        }
        // The requester follows it from their request → keep it
        const request = await this.prisma.workRequest.findUnique({ where: { workOrderId: id }, select: { requestNumber: true } });
        if (request) throw new ConflictException(`${current.woNumber} came from request ${request.requestNumber} — cancel it instead of deleting`);
        // The defect keeps pointing to it (its cost may be charged to the contractor)
        const defect = await this.prisma.defect.findUnique({ where: { workOrderId: id }, select: { defectNumber: true } });
        if (defect) throw new ConflictException(`${current.woNumber} came from defect ${defect.defectNumber} — cancel it instead of deleting`);
        // Its parts history (stock movements, costs) must stay
        const partLines = await this.prisma.workOrderPart.count({ where: { workOrderId: id } });
        if (partLines > 0) throw new ConflictException(`${current.woNumber} has parts history — keep it cancelled instead of deleting`);
        // Its photo files are removed after the commit (the rows go with the work order — cascade)
        const photos = await this.prisma.workOrderPhoto.findMany({ where: { workOrderId: id }, select: { storedName: true } });
        await this.prisma.$transaction(async (tx) => {
            await tx.workOrder.delete({ where: { id } }); // activity rows go with it (cascade)
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.workOrder, entityId: id, entityCode: current.woNumber, summary: `Deleted work order ${current.woNumber}: ${current.title}`, places: [current] });
        });
        await this.storage.removeQuietly(photos.map((p) => p.storedName));
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Work order of this company inside the user's scope → 404 otherwise
    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<CurrentWorkOrder> {
        const row = await this.prisma.workOrder.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, workOrderScopeFilter(actor.scope)] },
            select: CURRENT_SELECT,
        });
        if (!row) throw new NotFoundException("Work order not found");
        return row;
    }

    // Parts move only while the work is not finished → 409
    private assertPartsOpen(current: CurrentWorkOrder) {
        if (!(PARTS_STATUSES as readonly string[]).includes(current.status)) {
            throw new ConflictException(`Parts can't be issued or returned on a ${STATUS_LABEL[current.status].toLowerCase()} work order`);
        }
    }

    // Cancel: everything still issued goes back to its store (inside the status-change transaction)
    private async returnAllParts(tx: Prisma.TransactionClient, current: CurrentWorkOrder, actor: Actor) {
        const lines = await tx.workOrderPart.findMany({
            where: { workOrderId: current.id },
            select: { id: true, storeId: true, quantity: true, returnedQuantity: true, unitCost: true, part: { select: { id: true, partCode: true, unit: true } } },
        });
        const returned: string[] = [];
        for (const line of lines) {
            const left = returnable({ quantity: Number(line.quantity), returnedQuantity: Number(line.returnedQuantity) });
            if (left <= 0) continue;
            await tx.workOrderPart.update({ where: { id: line.id }, data: { returnedQuantity: line.quantity } });
            await this.stock.move(tx, {
                companyId: current.companyId,
                part: line.part,
                move: { type: "RETURN", storeId: line.storeId, quantity: left },
                unitCost: Number(line.unitCost),
                workOrderId: current.id,
                workOrderPartId: line.id,
                workOrderCode: current.woNumber,
                note: `${current.woNumber} cancelled`,
                actor: stockActor(actor),
            });
            returned.push(`${formatQuantity(left, line.part.unit)} ${line.part.partCode}`);
        }
        if (returned.length) await this.log(tx, current.id, actor, "UPDATED", `Returned to stock (cancelled): ${returned.join(", ")}`);
    }

    // Ids from the BODY: category (WORK_ORDER), asset (same building), requester, assignees (ACTIVE staff),
    // vendor (ACTIVE when newly chosen; the current one may stay even if inactive now) → 400
    private async assertRelations(companyCode: string, buildingId: string, fields: FieldValues, assigneeIds: string[], currentVendorId?: string | null) {
        const company = { company: { code: companyCode } };

        if (fields.vendorId) {
            const vendor = await this.prisma.vendor.findFirst({ where: { id: fields.vendorId, ...company }, select: { name: true, status: true } });
            if (!vendor) throw new BadRequestException("Vendor not found in your company");
            if (vendor.status !== "ACTIVE" && fields.vendorId !== currentVendorId) throw new BadRequestException(`${vendor.name} is inactive`);
        }

        if (fields.categoryId) {
            const category = await this.prisma.category.findFirst({ where: { id: fields.categoryId, ...company }, select: { type: true } });
            if (!category || category.type !== "WORK_ORDER") throw new BadRequestException("Select a work-order category");
        }
        if (fields.assetId) {
            const asset = await this.prisma.asset.findFirst({ where: { id: fields.assetId, ...company }, select: { assetCode: true, buildingId: true } });
            if (!asset) throw new BadRequestException("Asset not found in your company");
            if (asset.buildingId !== buildingId) throw new BadRequestException(`${asset.assetCode} is not in this building`);
        }
        if (fields.requesterResidentId) {
            const resident = await this.prisma.resident.count({ where: { id: fields.requesterResidentId, ...company } });
            if (!resident) throw new BadRequestException("Requester not found in your company");
        }

        const ids = [...new Set(assigneeIds)];
        const staff = await this.prisma.staff.findMany({ where: { id: { in: ids }, ...company, status: "ACTIVE" }, select: { id: true, name: true } });
        if (staff.length !== ids.length) throw new BadRequestException("Assignees must be active staff of your company");
        return staff;
    }

    // "Today" in the company's time zone (General settings) as a date → overdue checks
    private async today(companyCode: string) {
        const { timezone } = await this.settings.getSetting(companyCode, "general");
        const iso = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
        return new Date(`${iso}T00:00:00.000Z`);
    }

    // One timeline row; actor null = "System" (automation)
    private log(db: Prisma.TransactionClient, workOrderId: string, actor: Actor | null, type: WorkOrderActivityType, message: string) {
        return db.workOrderActivity.create({
            data: { workOrderId, type, message, userId: actor?.userId ?? null, actorName: actor?.name ?? "System" },
        });
    }

    // Asset automation results → timeline rows by "System"
    private async logAssetChanges(tx: Prisma.TransactionClient, workOrderId: string, changes: { assetCode: string; status: string }[]) {
        for (const c of changes) {
            const text = c.status === "UNDER_MAINTENANCE" ? "set to Under Maintenance" : "back to Active";
            await this.log(tx, workOrderId, null, "UPDATED", `Asset ${c.assetCode} ${text}`);
        }
    }
}

// Settings decide the 6 optional fields: required + empty → 400; disabled → not saved on create,
// kept as it is on edit ("current"). Requester = a resident OR a typed name, never both.
function applyFieldRules(settings: WorkOrderSettings, dto: WorkOrderDto, current?: CurrentWorkOrder): FieldValues {
    const errors: string[] = [];
    const mode = (key: FieldKey) => settings.fields[key];

    // One field: empty → null; disabled → keep / drop; required → must be there
    function pick<T>(key: FieldKey, value: T | null | undefined, currentValue: T | null | undefined): T | null {
        if (mode(key) === "disabled") return current ? (currentValue ?? null) : null;
        const v = value === undefined || value === "" ? null : value;
        if (mode(key) === "required" && v === null) errors.push(`${FIELD_LABEL[key]} is required`);
        return v;
    }

    if (dto.requesterResidentId && dto.requesterName) errors.push("Choose a resident or type a requester name, not both");

    const values: FieldValues = {
        description: pick("description", dto.description, current?.description),
        categoryId: pick("category", dto.categoryId, current?.categoryId),
        priority: pick("priority", dto.priority, current?.priority),
        assetId: pick("asset", dto.assetId, current?.assetId),
        dueDate: pick("dueDate", toDate(dto.dueDate), current?.dueDate),
        requesterResidentId: null,
        requesterName: null,
        vendorId: pick("vendor", dto.vendorId, current?.vendorId),
    };

    // Requester: both inputs count as one field
    if (mode("requester") === "disabled") {
        values.requesterResidentId = current?.requesterResidentId ?? null;
        values.requesterName = current?.requesterName ?? null;
    } else {
        values.requesterResidentId = dto.requesterResidentId || null;
        values.requesterName = dto.requesterName || null;
        if (mode("requester") === "required" && !values.requesterResidentId && !values.requesterName) errors.push("Requester is required");
    }

    if (errors.length) throw new BadRequestException(errors);
    return values;
}

// Labels of the fields that differ (for "Changed title, due date")
function changedFields(
    current: CurrentWorkOrder,
    next: FieldValues & { title: string; buildingId: string; levelId: string | null; unitId: string | null },
): string[] {
    const changed: string[] = [];
    if (current.title !== next.title) changed.push("title");
    if ((current.description ?? null) !== next.description) changed.push("description");
    if (current.categoryId !== next.categoryId) changed.push("category");
    if (current.priority !== next.priority) changed.push("priority");
    if (current.buildingId !== next.buildingId || current.levelId !== next.levelId || current.unitId !== next.unitId) changed.push("location");
    if (current.assetId !== next.assetId) changed.push("asset");
    if (!sameDay(current.dueDate, next.dueDate)) changed.push("due date");
    if (current.requesterResidentId !== next.requesterResidentId || current.requesterName !== next.requesterName) changed.push("requester");
    if (current.vendorId !== next.vendorId) changed.push("vendor");
    return changed;
}

// Work-order actor → stock movement actor
const stockActor = (actor: Actor): StockActor => ({ userId: actor.userId, name: actor.name });

// Flat shape for the front end: names next to the fields, + "overdue"
function flatten<T extends Prisma.WorkOrderGetPayload<{ include: typeof LIST_INCLUDE }>>(row: T, today: Date) {
    const { category, building, level, unit, asset, requester, createdBy, closedBy, parts, appointments, ...wo } = row;
    // Parts cost = what is still used × the cost frozen at issue; total = labor + parts
    const partsCost = round2(parts.reduce((sum, l) => sum + lineCost({ quantity: Number(l.quantity), returnedQuantity: Number(l.returnedQuantity), unitCost: Number(l.unitCost) }), 0));
    return {
        ...wo,
        partsCost,
        totalCost: round2(partsCost + Number(wo.laborCost ?? 0)),
        categoryName: category?.name ?? null,
        categoryColor: category?.color ?? null,
        buildingName: building.name,
        buildingCode: building.code,
        levelName: level?.name ?? null,
        unitNumber: unit?.number ?? null,
        assetCode: asset?.assetCode ?? null,
        assetName: asset?.name ?? null,
        requesterDisplay: requester?.name ?? wo.requesterName ?? null,
        createdByName: createdBy?.name ?? null,
        closedByName: closedBy?.name ?? null,
        overdue: !!wo.dueDate && wo.dueDate < today && OPEN_STATUSES.includes(wo.status),
        visit: appointments[0] ?? null, // the open tenant visit (Step 35)
    };
}
