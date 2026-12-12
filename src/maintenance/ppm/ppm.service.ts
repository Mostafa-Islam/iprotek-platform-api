/**
 * File: src/maintenance/ppm/ppm.service.ts
 * Purpose: PPM plans (Maintenance module). Every read and write goes through the role's data scope
 *          (all / assigned buildings / own = plans that name my staff record → 404 outside).
 *          Rules:
 *          - number PPM-0001 generated here (withCodeRetry)
 *          - category of type PM (400); optional work-order category of type WORK_ORDER (400);
 *            place via UnitsService.assertPlace; assets of the company, in the plan's building, not disposed (400);
 *            assignees = ACTIVE staff (400); "create N days before" shorter than the repeat period (400)
 *          - nextDueDate = first due date on or after today (company time zone) — and after the last generated
 *            one when the schedule is edited or the plan resumed (no backlog for the paused time)
 *          - pause: no new work orders, existing ones untouched; resume: from today on
 *          - a plan with work orders can't be deleted (409 → pause it)
 *          - POST /ppm/run with asOf only when PPM_ALLOW_ASOF=true (400 otherwise)
 *          Audit log (AuditService, same transaction): create, edit (changed fields), pause / resume, delete.
 *          Work orders made by the generator are audited as "System" (WorkOrdersService.createFromPlan).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { withNameLabel, withPlaceLabel } from "../../audit/audit-labels.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { allowsBuilding, DataScopeService, scopeWhere, type Actor, type DataScope } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { STAFF_SKILLS } from "../../staff/staff.schema.js";
import { OPEN_STATUSES } from "../work-orders/work-order-status.js";
import { PpmGeneratorService } from "./ppm-generator.service.js";
import { addDays, firstOnOrAfter, frequencyLabel, isoDate, minPeriodDays, parseDate, upcoming, type Schedule } from "./ppm-schedule.js";
import type { PpmFilterDto, PpmPlanDto, PpmRunDto } from "./ppm.schema.js";

// Names read back for the list (open work orders → "overdue" and "upcoming due")
const LIST_INCLUDE = {
    category: { select: { name: true, color: true } },
    workOrderCategory: { select: { name: true } },
    building: { select: { name: true, code: true } },
    level: { select: { name: true } },
    unit: { select: { number: true } },
    assets: { orderBy: { assetCode: "asc" }, select: { id: true, assetCode: true, name: true, status: true } },
    assignees: { orderBy: { name: "asc" }, select: { id: true, name: true, employeeId: true } },
    workOrders: { where: { status: { in: OPEN_STATUSES } }, select: { dueDate: true } },
    tasks: { orderBy: { sortOrder: "asc" }, select: { id: true, title: true } }, // checklist (Edit form from the list)
    _count: { select: { workOrders: true } },
} satisfies Prisma.PpmPlanInclude;
type ListRow = Prisma.PpmPlanGetPayload<{ include: typeof LIST_INCLUDE }>;

// Finished work orders (count for the completion rate)
const DONE = ["COMPLETED", "CLOSED"];

// Data scope → Prisma filter for plans ("own" = plans naming my staff record; no staff record → nothing)
const scopeFilter = (scope: DataScope): Prisma.PpmPlanWhereInput =>
    scopeWhere<Prisma.PpmPlanWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ staffId }) => (staffId ? { assignees: { some: { id: staffId } } } : { id: { in: [] } }),
    }) ?? {};

// POST /ppm/run "asOf" switch (development / testing only)
const allowAsOf = () => process.env.PPM_ALLOW_ASOF === "true";

// The schedule part of a plan or a body
const scheduleOf = (p: { frequencyUnit: Schedule["frequencyUnit"]; interval: number; startDate: Date | string }): Schedule => ({
    frequencyUnit: p.frequencyUnit,
    interval: p.interval,
    startDate: typeof p.startDate === "string" ? parseDate(p.startDate) : p.startDate,
});

@Injectable()
export class PpmService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // core: place rules
        private readonly settings: SettingsService, // core: company time zone
        private readonly scopes: DataScopeService, // core: data scope
        private readonly generator: PpmGeneratorService, // same module
        private readonly audit: AuditService, // core audit log
    ) { }

    // ---------- Read ----------

    // Plans in the user's scope with filters, + "today" and whether the asOf test switch is on
    async findAll(companyCode: string, userId: string, filter: PpmFilterDto) {
        const actor = await this.scopes.actor(userId);
        const today = await this.settings.companyToday(companyCode);
        const search = filter.search;

        const rows = await this.prisma.ppmPlan.findMany({
            where: {
                AND: [
                    { company: { code: companyCode } },
                    scopeFilter(actor.scope),
                    filter.status ? { status: filter.status } : {},
                    filter.buildingId ? { buildingId: filter.buildingId } : {},
                    filter.categoryId ? { categoryId: filter.categoryId } : {},
                    filter.frequencyUnit ? { frequencyUnit: filter.frequencyUnit } : {},
                    filter.assetId ? { assets: { some: { id: filter.assetId } } } : {},
                    search ? { OR: [{ title: { contains: search, mode: "insensitive" } }, { planNumber: { contains: search, mode: "insensitive" } }] } : {},
                ],
            },
            orderBy: { planNumber: "desc" },
            include: LIST_INCLUDE,
        });
        // ?due=week uses the same dueThisWeek as the list column and the dashboard
        const plans = rows.map((r) => flatten(r, today));
        return { today: isoDate(today), allowAsOf: allowAsOf(), plans: filter.due === "week" ? plans.filter((p) => p.dueThisWeek) : plans };
    }

    // One plan + its work-order history and rates; 404 outside the scope
    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const today = await this.settings.companyToday(companyCode);
        const { timezone } = await this.settings.getSetting(companyCode, "general");

        const row = await this.prisma.ppmPlan.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, scopeFilter(actor.scope)] },
            include: {
                ...LIST_INCLUDE,
                createdBy: { select: { name: true } },
                pausedBy: { select: { name: true } },
            },
        });
        if (!row) throw new NotFoundException("PPM plan not found");

        const history = await this.prisma.workOrder.findMany({
            where: { ppmPlanId: id },
            orderBy: [{ dueDate: "desc" }, { woNumber: "desc" }],
            select: {
                id: true,
                woNumber: true,
                title: true,
                status: true,
                dueDate: true,
                completedAt: true,
                ppmPreviousOpen: true,
                asset: { select: { assetCode: true } },
                _count: { select: { ppmAssets: true } },
            },
        });

        // Completion rate: finished ÷ (already due or finished, cancelled left out). On time: finished by the due date.
        const counted = history.filter((w) => w.status !== "CANCELLED" && (DONE.includes(w.status) || (w.dueDate && w.dueDate <= today)));
        const done = history.filter((w) => DONE.includes(w.status));
        const localDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
        const onTime = done.filter((w) => w.completedAt && w.dueDate && localDay(w.completedAt) <= isoDate(w.dueDate));

        const { createdBy, pausedBy, ...base } = flatten(row, today);
        return {
            ...base,
            today: isoDate(today), // company "today" (Edit form preview)
            createdByName: createdBy?.name ?? null,
            pausedByName: pausedBy?.name ?? null,
            // The next 3 due dates still to be generated
            nextDueDates: base.ended ? [] : upcoming(scheduleOf(row), row.nextDueDate, 3, row.endDate).map(isoDate),
            completionRate: counted.length ? Math.round((done.length / counted.length) * 100) : null,
            onTimeRate: done.length ? Math.round((onTime.length / done.length) * 100) : null,
            countedWorkOrders: counted.length,
            doneWorkOrders: done.length,
            history: history.map(({ asset, _count, ...w }) => ({
                ...w,
                assetCode: asset?.assetCode ?? null,
                assetCount: _count.ppmAssets,
                onTime: DONE.includes(w.status) ? !!(w.completedAt && w.dueDate && localDay(w.completedAt) <= isoDate(w.dueDate)) : null,
                overdue: !!w.dueDate && w.dueDate < today && OPEN_STATUSES.includes(w.status),
            })),
        };
    }

    // Everything the Add / Edit form needs, limited to the user's scope
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const company = { company: { code: companyCode } };
        const inBuildings = actor.scope.kind === "assigned" ? { buildingId: { in: actor.scope.buildingIds } } : {};
        const buildingIds = actor.scope.kind === "assigned" ? { id: { in: actor.scope.buildingIds } } : {};

        const [buildings, levels, units, categories, assets, staff] = await Promise.all([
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
            this.prisma.category.findMany({
                where: { ...company, type: { in: ["PM", "WORK_ORDER"] } },
                orderBy: { name: "asc" },
                select: { id: true, type: true, name: true, color: true },
            }),
            this.prisma.asset.findMany({
                where: { ...company, ...inBuildings, status: { not: "DISPOSED" } },
                orderBy: { assetCode: "asc" },
                select: { id: true, assetCode: true, name: true, buildingId: true, status: true },
            }),
            this.prisma.staff.findMany({
                where: { ...company, status: "ACTIVE" },
                orderBy: { name: "asc" },
                select: { id: true, employeeId: true, name: true, jobTitle: true, skills: true, buildings: { select: { id: true } } },
            }),
        ]);

        return {
            buildings,
            levels,
            units,
            pmCategories: categories.filter((c) => c.type === "PM"),
            workOrderCategories: categories.filter((c) => c.type === "WORK_ORDER"),
            assets,
            staff: staff.map(({ buildings: b, ...s }) => ({ ...s, buildingIds: b.map((x) => x.id) })),
            skills: STAFF_SKILLS,
        };
    }

    // ---------- Write ----------

    // New ACTIVE plan with the next PPM number; first due date = first one on or after today
    async create(companyCode: string, userId: string, dto: PpmPlanDto) {
        const actor = await this.scopes.actor(userId);
        const place = await this.units.assertPlace(companyCode, dto);
        if (!allowsBuilding(actor.scope, place.buildingId)) throw new BadRequestException("You can only use your own buildings");
        await this.assertAppointmentPlace(dto, place.unitId);
        await this.assertRelations(companyCode, place.buildingId, dto);
        assertLeadDays(dto);

        const today = await this.settings.companyToday(companyCode);
        const nextDueDate = firstOnOrAfter(scheduleOf(dto), today);

        // The number is read again on the retry, so a double click gets the next number instead of an error
        return withCodeRetry(async () => {
            const used = await this.prisma.ppmPlan.findMany({ where: { companyId: place.companyId }, select: { planNumber: true } });
            return this.prisma.$transaction(async (tx) => {
                const plan = await tx.ppmPlan.create({
                    data: {
                        ...toData(dto),
                        companyId: place.companyId,
                        planNumber: nextCode("PPM-", 4, used.map((p) => p.planNumber)),
                        buildingId: place.buildingId,
                        levelId: place.levelId,
                        unitId: place.unitId,
                        nextDueDate,
                        createdById: actor.userId,
                        assets: { connect: dto.assetIds.map((id) => ({ id })) },
                        assignees: { connect: assigneeIds(dto).map((id) => ({ id })) },
                        tasks: { create: dto.tasks.map((title, sortOrder) => ({ title, sortOrder })) },
                    },
                    select: { id: true, planNumber: true },
                });
                await this.audit.log(tx, {
                    companyId: place.companyId,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.ppmPlan,
                    entityId: plan.id,
                    entityCode: plan.planNumber,
                    summary: `Created PPM plan ${plan.planNumber}: ${dto.title} (${dto.assetIds.length} asset(s), first due ${isoDate(nextDueDate)})`,
                });
                return plan;
            });
        });
    }

    // Edits a plan. A changed schedule recalculates the next due date (from today, after the last generated one).
    // Existing work orders are never changed; checklist / title changes affect the next work orders only.
    async update(companyCode: string, userId: string, id: string, dto: PpmPlanDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        const place = await this.units.assertPlace(companyCode, dto);
        if (!allowsBuilding(actor.scope, place.buildingId)) throw new BadRequestException("You can only use your own buildings");
        await this.assertAppointmentPlace(dto, place.unitId);
        await this.assertRelations(companyCode, place.buildingId, dto);
        assertLeadDays(dto);

        const scheduleChanged =
            current.frequencyUnit !== dto.frequencyUnit || current.interval !== dto.interval || isoDate(current.startDate) !== dto.startDate;
        const nextDueDate = scheduleChanged ? await this.nextFromToday(companyCode, id, scheduleOf(dto)) : current.nextDueDate;

        // Audit: changed fields with readable values (place, categories, assets, assignees, checklist)
        const before = await this.prisma.ppmPlan.findUniqueOrThrow({
            where: { id },
            include: {
                assets: { select: { id: true, assetCode: true } },
                assignees: { select: { id: true, name: true } },
                tasks: { select: { title: true }, orderBy: { sortOrder: "asc" } },
            },
        });
        const nextPlace = { buildingId: place.buildingId, levelId: place.levelId, unitId: place.unitId };
        const changes = diffChanges(before, { ...toData(dto), ...nextPlace, nextDueDate });
        await withPlaceLabel(this.prisma, changes, before, nextPlace);
        const categoryName = async (cid: string) => (await this.prisma.category.findUnique({ where: { id: cid }, select: { name: true } }))?.name;
        await withNameLabel(changes, "categoryId", "category", categoryName);
        await withNameLabel(changes, "workOrderCategoryId", "workOrderCategory", categoryName);
        const sameList = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join();
        if (!sameList(before.assets.map((a) => a.id), dto.assetIds)) {
            const codes = await this.prisma.asset.findMany({ where: { id: { in: dto.assetIds } }, select: { assetCode: true } });
            changes.assets = { from: before.assets.map((a) => a.assetCode).sort(), to: codes.map((a) => a.assetCode).sort() };
        }
        if (!sameList(before.assignees.map((a) => a.id), assigneeIds(dto))) {
            const names = await this.prisma.staff.findMany({ where: { id: { in: assigneeIds(dto) } }, select: { name: true } });
            changes.assignees = { from: before.assignees.map((a) => a.name).sort(), to: names.map((s) => s.name).sort() };
        }
        if (before.tasks.map((t) => t.title).join("\n") !== dto.tasks.join("\n")) changes.checklist = { from: before.tasks.map((t) => t.title), to: dto.tasks };

        await this.prisma.$transaction(async (tx) => {
            await tx.ppmTask.deleteMany({ where: { planId: id } });
            await tx.ppmPlan.update({
                where: { id },
                data: {
                    ...toData(dto),
                    buildingId: place.buildingId,
                    levelId: place.levelId,
                    unitId: place.unitId,
                    nextDueDate,
                    assets: { set: dto.assetIds.map((a) => ({ id: a })) },
                    assignees: { set: assigneeIds(dto).map((a) => ({ id: a })) },
                    tasks: { create: dto.tasks.map((title, sortOrder) => ({ title, sortOrder })) },
                },
            });
            if (Object.keys(changes).length) {
                await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.ppmPlan, entityId: id, entityCode: current.planNumber, summary: `Edited PPM plan ${current.planNumber}`, changes });
            }
        });
        return { ok: true };
    }

    // Pause: no new work orders; existing ones are not touched
    async pause(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const plan = await this.findVisible(companyCode, actor, id);
        if (plan.status === "PAUSED") throw new ConflictException(`${plan.planNumber} is already paused`);
        await this.prisma.$transaction(async (tx) => {
            await tx.ppmPlan.update({ where: { id }, data: { status: "PAUSED", pausedAt: new Date(), pausedById: actor.userId } });
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.ppmPlan,
                entityId: id,
                entityCode: plan.planNumber,
                summary: `Paused PPM plan ${plan.planNumber}`,
                changes: { status: { from: "ACTIVE", to: "PAUSED" } },
            });
        });
        return { ok: true };
    }

    // Resume: next due date from today on (no backlog for the paused time)
    async resume(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const plan = await this.findVisible(companyCode, actor, id);
        if (plan.status === "ACTIVE") throw new ConflictException(`${plan.planNumber} is already active`);
        const nextDueDate = await this.nextFromToday(companyCode, id, scheduleOf(plan));
        await this.prisma.$transaction(async (tx) => {
            await tx.ppmPlan.update({ where: { id }, data: { status: "ACTIVE", pausedAt: null, pausedById: null, nextDueDate } });
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.ppmPlan,
                entityId: id,
                entityCode: plan.planNumber,
                summary: `Resumed PPM plan ${plan.planNumber} (next due ${isoDate(nextDueDate)})`,
                changes: { status: { from: "PAUSED", to: "ACTIVE" }, nextDueDate: { from: isoDate(plan.nextDueDate), to: isoDate(nextDueDate) } },
            });
        });
        return { ok: true, nextDueDate: isoDate(nextDueDate) };
    }

    // "Generate now": the next due date's work order(s) right away, even before the create-on date
    async generateNow(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const plan = await this.findVisible(companyCode, actor, id);
        if (plan.status === "PAUSED") throw new ConflictException(`${plan.planNumber} is paused — resume it first`);
        if (plan.endDate && plan.nextDueDate > plan.endDate) throw new ConflictException(`${plan.planNumber} has ended (end date ${isoDate(plan.endDate)})`);

        const workOrders = await this.generator.runPlan(id, await this.settings.companyToday(companyCode), true);
        const after = await this.prisma.ppmPlan.findUniqueOrThrow({ where: { id }, select: { lastRunNote: true, nextDueDate: true } });
        return { workOrders, note: after.lastRunNote, nextDueDate: isoDate(after.nextDueDate) };
    }

    // Runs the generator now for the plans in the user's scope. asOf = "as if today were" (PPM_ALLOW_ASOF=true only)
    async run(companyCode: string, userId: string, dto: PpmRunDto) {
        if (dto.asOf && !allowAsOf()) throw new BadRequestException("asOf is turned off — set PPM_ALLOW_ASOF=true in the API .env (development only)");
        const actor = await this.scopes.actor(userId);
        const today = dto.asOf ? parseDate(dto.asOf) : await this.settings.companyToday(companyCode);
        const result = await this.generator.runCompany(companyCode, today, { AND: [scopeFilter(actor.scope), dto.planId ? { id: dto.planId } : {}] });
        return { asOf: isoDate(today), ...result };
    }

    // A plan with work orders keeps its history → pause it instead
    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const plan = await this.findVisible(companyCode, actor, id);
        const orders = await this.prisma.workOrder.count({ where: { ppmPlanId: id } });
        if (orders > 0) throw new ConflictException(`${plan.planNumber} has ${orders} work order(s) — pause it instead of deleting`);
        await this.prisma.$transaction(async (tx) => {
            await tx.ppmPlan.delete({ where: { id } }); // checklist goes with it (cascade)
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.ppmPlan, entityId: id, entityCode: plan.planNumber, summary: `Deleted PPM plan ${plan.planNumber}` });
        });
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Plan of this company inside the user's scope → 404 otherwise
    private async findVisible(companyCode: string, actor: Actor, id: string) {
        const plan = await this.prisma.ppmPlan.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, scopeFilter(actor.scope)] },
            select: { id: true, planNumber: true, status: true, frequencyUnit: true, interval: true, startDate: true, endDate: true, nextDueDate: true },
        });
        if (!plan) throw new NotFoundException("PPM plan not found");
        return plan;
    }

    // First due date on or after today AND after the last one already generated (never the same date twice)
    private async nextFromToday(companyCode: string, planId: string, schedule: Schedule) {
        const today = await this.settings.companyToday(companyCode);
        const last = await this.prisma.workOrder.aggregate({ where: { ppmPlanId: planId, ppmKey: { not: null } }, _max: { dueDate: true } });
        const afterLast = last._max.dueDate ? addDays(last._max.dueDate, 1) : today;
        return firstOnOrAfter(schedule, afterLast > today ? afterLast : today);
    }

    // "Needs a tenant appointment" (Step 35) only for a plan on a unit of category UNIT (not a building, level or common area)
    private async assertAppointmentPlace(dto: PpmPlanDto, unitId: string | null) {
        if (!dto.needsAppointment) return;
        if (!unitId) throw new BadRequestException("A tenant appointment needs a unit — choose the unit of the plan");
        const unit = await this.prisma.unit.findUnique({ where: { id: unitId }, select: { category: true } });
        if (unit?.category !== "UNIT") throw new BadRequestException("Common areas don't need a tenant appointment");
    }

    // Ids from the BODY: categories (PM / WORK_ORDER), assets (same building, not disposed), assignees (ACTIVE staff) → 400
    private async assertRelations(companyCode: string, buildingId: string, dto: PpmPlanDto) {
        const company = { company: { code: companyCode } };

        const category = await this.prisma.category.findFirst({ where: { id: dto.categoryId, ...company }, select: { type: true } });
        if (!category || category.type !== "PM") throw new BadRequestException("Select a PM category");
        if (dto.workOrderCategoryId) {
            const woCategory = await this.prisma.category.findFirst({ where: { id: dto.workOrderCategoryId, ...company }, select: { type: true } });
            if (!woCategory || woCategory.type !== "WORK_ORDER") throw new BadRequestException("Select a work-order category");
        }

        const assetIds = [...new Set(dto.assetIds)];
        const assets = await this.prisma.asset.findMany({ where: { id: { in: assetIds }, ...company }, select: { assetCode: true, buildingId: true, status: true } });
        if (assets.length !== assetIds.length) throw new BadRequestException("Asset not found in your company");
        const elsewhere = assets.filter((a) => a.buildingId !== buildingId).map((a) => a.assetCode);
        if (elsewhere.length) throw new BadRequestException(`${elsewhere.join(", ")} ${elsewhere.length === 1 ? "is" : "are"} not in this building`);
        const disposed = assets.filter((a) => a.status === "DISPOSED").map((a) => a.assetCode);
        if (disposed.length) throw new BadRequestException(`${disposed.join(", ")} ${disposed.length === 1 ? "is" : "are"} disposed`);

        const ids = assigneeIds(dto);
        const staff = await this.prisma.staff.count({ where: { id: { in: ids }, ...company, status: "ACTIVE" } });
        if (staff !== ids.length) throw new BadRequestException("Assignees must be active staff of your company");
    }
}

// Assignees are kept only in STAFF mode (SKILL mode picks someone at generation time)
const assigneeIds = (dto: PpmPlanDto) => (dto.assignmentMode === "STAFF" ? [...new Set(dto.assigneeIds)] : []);

// "Create N days before" must be shorter than the shortest repeat period, or work orders would stack up
function assertLeadDays(dto: PpmPlanDto) {
    const min = minPeriodDays(dto.frequencyUnit, dto.interval);
    if (dto.leadDays >= min) {
        throw new BadRequestException(`"Create before due date" must be less than ${min} day(s) — the plan repeats ${frequencyLabel(dto.frequencyUnit, dto.interval).toLowerCase()}`);
    }
}

// Body → database fields (empty → null; place, assets, assignees and tasks are added by the caller)
function toData(dto: PpmPlanDto) {
    return {
        title: dto.title,
        description: dto.description || null,
        categoryId: dto.categoryId,
        workOrderCategoryId: dto.workOrderCategoryId || null,
        priority: dto.priority ?? null,
        assignmentMode: dto.assignmentMode,
        skill: dto.assignmentMode === "SKILL" ? (dto.skill ?? null) : null,
        estimatedMinutes: dto.estimatedMinutes ?? null,
        workOrderMode: dto.workOrderMode,
        frequencyUnit: dto.frequencyUnit,
        interval: dto.interval,
        startDate: parseDate(dto.startDate),
        endDate: dto.endDate ? parseDate(dto.endDate) : null,
        leadDays: dto.leadDays,
        needsAppointment: dto.needsAppointment,
    };
}

// Flat shape for the front end + computed state:
// ended (end date passed), overdue (an open work order past its due date), upcomingDue (earliest open
// work order or the next due date), dueThisWeek (upcomingDue in the next 7 days)
function flatten<T extends ListRow>(row: T, today: Date) {
    const { category, workOrderCategory, building, level, unit, workOrders, _count, ...p } = row;
    const ended = !!p.endDate && p.nextDueDate > p.endDate;
    const openDue = workOrders.map((w) => w.dueDate).filter((d): d is Date => !!d);
    const candidates = [...openDue, ...(p.status === "ACTIVE" && !ended ? [p.nextDueDate] : [])].sort((a, b) => a.getTime() - b.getTime());
    const upcomingDue = candidates.find((d) => d >= today) ?? null;

    return {
        ...p,
        categoryName: category.name,
        categoryColor: category.color,
        workOrderCategoryName: workOrderCategory?.name ?? null,
        buildingName: building.name,
        buildingCode: building.code,
        levelName: level?.name ?? null,
        unitNumber: unit?.number ?? null,
        frequencyLabel: frequencyLabel(p.frequencyUnit, p.interval),
        taskCount: p.tasks.length,
        workOrderCount: _count.workOrders,
        openWorkOrders: workOrders.length,
        ended,
        overdue: openDue.some((d) => d < today),
        upcomingDue,
        dueThisWeek: !!upcomingDue && upcomingDue <= addDays(today, 6),
        nextCreateOn: addDays(p.nextDueDate, -p.leadDays),
    };
}
