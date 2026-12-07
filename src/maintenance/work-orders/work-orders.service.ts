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
 *          - a work order converted from a work request can't be deleted (409 → cancel it instead)
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, WorkOrderActivityType } from "../../generated/prisma/client.js";
import { actorCan, allowsBuilding, DataScopeService, scopeWhere, type Actor, type DataScope } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingValue } from "../../settings/settings.registry.js";
import { SettingsService } from "../../settings/settings.service.js";
import { AssetsService } from "../assets/assets.service.js";
import type { CommentDto, StatusChangeDto, WorkOrderDto, WorkOrderFilterDto } from "./work-order.schema.js";
import { canMove, FINAL_STATUSES, moveError, OPEN_STATUSES, STATUS_LABEL } from "./work-order-status.js";

type WorkOrderSettings = SettingValue<"work-orders">;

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
} satisfies Prisma.WorkOrderInclude;

// The work order as it is now (for the rules and the "what changed" message)
const CURRENT_SELECT = {
    id: true,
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
    startedAt: true,
    assignees: { select: { id: true, name: true } },
} satisfies Prisma.WorkOrderSelect;
type CurrentWorkOrder = Prisma.WorkOrderGetPayload<{ select: typeof CURRENT_SELECT }>;

// Settings field key → label used in messages (image, files, tasks, vendor don't exist yet → ignored)
const FIELD_LABEL = { description: "Description", category: "Category", priority: "Priority", asset: "Asset", dueDate: "Due date", requester: "Requester" } as const;
type FieldKey = keyof typeof FIELD_LABEL;

// The 6 settings-controlled values after the field rules
type FieldValues = {
    description: string | null;
    categoryId: string | null;
    priority: NonNullable<WorkOrderDto["priority"]> | null;
    assetId: string | null;
    dueDate: Date | null;
    requesterResidentId: string | null;
    requesterName: string | null;
};

// "2026-03-01" → Date; empty → null
const toDate = (d?: string | null) => (d ? new Date(d) : null);
const sameDay = (a: Date | null, b: Date | null) => (a?.toISOString().slice(0, 10) ?? null) === (b?.toISOString().slice(0, 10) ?? null);

// Data scope → Prisma filter for work orders ("own" without a staff record matches nothing)
const scopeFilter = (scope: DataScope): Prisma.WorkOrderWhereInput =>
    scopeWhere<Prisma.WorkOrderWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ staffId }) => (staffId ? { assignees: { some: { id: staffId } } } : { id: { in: [] } }),
    }) ?? {};

@Injectable()
export class WorkOrdersService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // core: place rules
        private readonly settings: SettingsService, // core: work-order + general settings
        private readonly scopes: DataScopeService, // core: data scope
        private readonly assets: AssetsService, // same module: Under Maintenance automation
    ) { }

    // ---------- Read ----------

    // Work orders in the user's scope, with filters
    async findAll(companyCode: string, userId: string, filter: WorkOrderFilterDto) {
        const actor = await this.scopes.actor(userId);
        const today = await this.today(companyCode);
        const search = filter.search;

        const rows = await this.prisma.workOrder.findMany({
            where: {
                AND: [
                    { company: { code: companyCode } },
                    scopeFilter(actor.scope),
                    filter.status ? { status: { in: filter.status } } : {},
                    filter.priority ? { priority: filter.priority } : {},
                    filter.categoryId ? { categoryId: filter.categoryId } : {},
                    filter.buildingId ? { buildingId: filter.buildingId } : {},
                    filter.assetId ? { assetId: filter.assetId } : {},
                    filter.assigneeId ? { assignees: { some: { id: filter.assigneeId } } } : {},
                    // Overdue = due before today (company time zone) and not finished
                    filter.overdue === "true" ? { dueDate: { lt: today }, status: { in: OPEN_STATUSES } } : {},
                    search ? { OR: [{ title: { contains: search, mode: "insensitive" } }, { woNumber: { contains: search, mode: "insensitive" } }] } : {},
                ],
            },
            orderBy: { woNumber: "desc" },
            include: LIST_INCLUDE,
        });
        return rows.map((r) => flatten(r, today));
    }

    // One work order with its timeline; 404 if missing, another company's or outside the scope
    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const row = await this.prisma.workOrder.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, scopeFilter(actor.scope)] },
            include: {
                ...LIST_INCLUDE,
                activity: { orderBy: { createdAt: "asc" }, select: { id: true, type: true, message: true, actorName: true, createdAt: true } },
            },
        });
        if (!row) throw new NotFoundException("Work order not found");
        return flatten(row, await this.today(companyCode));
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

        const [settings, buildings, levels, units, staff, categories, assets, residents] = await Promise.all([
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
        const staff = await this.assertRelations(companyCode, place.buildingId, fields, dto.assigneeIds);

        // What changed (for the timeline)
        const changed = changedFields(current, { ...fields, title: dto.title, buildingId: place.buildingId, levelId: place.levelId, unitId: place.unitId });
        const before = new Set(current.assignees.map((a) => a.id));
        const after = new Set(dto.assigneeIds);
        const added = staff.filter((s) => !before.has(s.id)).map((s) => s.name);
        const removed = current.assignees.filter((a) => !after.has(a.id)).map((a) => a.name);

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
            if (!notes) throw new BadRequestException("Add completion notes to complete the work order");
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

        await this.prisma.$transaction(async (tx) => {
            await tx.workOrder.update({ where: { id }, data });
            await this.log(tx, id, actor, "STATUS_CHANGED", `${STATUS_LABEL[from]} → ${STATUS_LABEL[to]}${notes ? `: ${notes}` : ""}`);
            // In progress → asset Under Maintenance; nothing busy left → asset Active again
            await this.logAssetChanges(tx, id, await this.assets.refreshStatus(tx, [current.assetId]));
        });
        // TODO (notifications): notifyRequesterOnUpdates, notifyRequesterOnComplete, notifyOnClosedUpdates, notifyDueBefore
        return { ok: true };
    }

    // Comment in the timeline (work-orders.view is enough — the scope decides which work orders)
    async addComment(companyCode: string, userId: string, id: string, dto: CommentDto) {
        const actor = await this.scopes.actor(userId);
        await this.findVisible(companyCode, actor, id);
        await this.log(this.prisma, id, actor, "COMMENT", dto.message);
        return { ok: true };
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
        await this.prisma.workOrder.delete({ where: { id } }); // activity rows go with it (cascade)
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Work order of this company inside the user's scope → 404 otherwise
    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<CurrentWorkOrder> {
        const row = await this.prisma.workOrder.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, scopeFilter(actor.scope)] },
            select: CURRENT_SELECT,
        });
        if (!row) throw new NotFoundException("Work order not found");
        return row;
    }

    // Ids from the BODY: category (WORK_ORDER), asset (same building), requester, assignees (ACTIVE staff) → 400
    private async assertRelations(companyCode: string, buildingId: string, fields: FieldValues, assigneeIds: string[]) {
        const company = { company: { code: companyCode } };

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
    return changed;
}

// Flat shape for the front end: names next to the fields, + "overdue"
function flatten<T extends Prisma.WorkOrderGetPayload<{ include: typeof LIST_INCLUDE }>>(row: T, today: Date) {
    const { category, building, level, unit, asset, requester, createdBy, closedBy, ...wo } = row;
    return {
        ...wo,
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
    };
}
