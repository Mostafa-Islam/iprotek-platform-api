/**
 * File: src/maintenance/ppm/ppm-generator.service.ts
 * Purpose: Creates work orders from ACTIVE PPM plans (used by the scheduler, "Generate now" and POST /ppm/run).
 *          For one plan and "today" (company time zone):
 *          - due dates come from ppm-schedule.ts (anchored to the start date)
 *          - a due date is created when today ≥ due date − leadDays, and never after the end date
 *          - missed due dates (API down, long gap): only the LATEST missed one is created, the others are
 *            skipped and noted on the plan → no flood of old work orders
 *          - PER_ASSET → one work order per asset; SINGLE → one work order listing all the assets;
 *            no assets → one work order for the place. OUT_OF_SERVICE / DISPOSED assets are skipped (noted)
 *          - assignees: the plan's ACTIVE staff, or the least-busy ACTIVE staff with the plan's skill in the building
 *          - the plan's previous work order still open → the new one is still created, marked ppmPreviousOpen
 *          - "needs a tenant appointment" (Step 35) → a TO_BOOK visit with the unit's current resident in the same
 *            transaction (empty unit → timeline note only); one open visit per work order (partial unique index)
 *          No duplicates: the plan's nextDueDate is moved on with a conditional update (only one run wins) and
 *          every work order has a unique ppmKey "<planId>:<due date>:<assetId|->".
 */
import { Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { withCodeRetry } from "../../common/codes.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SubscriptionsService } from "../../subscriptions/subscriptions.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { OPEN_STATUSES } from "../work-orders/work-order-status.js";
import { WorkOrdersService } from "../work-orders/work-orders.service.js";
import { addDays, indexOnOrAfter, isoDate, occurrence, type Schedule } from "./ppm-schedule.js";

// What the generator reads of a plan
const PLAN_SELECT = {
    id: true,
    companyId: true,
    planNumber: true,
    title: true,
    description: true,
    workOrderCategoryId: true,
    priority: true,
    buildingId: true,
    levelId: true,
    unitId: true,
    assignmentMode: true,
    skill: true,
    estimatedMinutes: true,
    workOrderMode: true,
    frequencyUnit: true,
    interval: true,
    startDate: true,
    endDate: true,
    leadDays: true,
    needsAppointment: true, // Step 35: a TO_BOOK visit per work order (AppointmentsService.openForPlan)
    nextDueDate: true,
    status: true,
    tasks: { orderBy: { sortOrder: "asc" }, select: { title: true } },
    assets: { orderBy: { assetCode: "asc" }, select: { id: true, assetCode: true, name: true, status: true } },
    assignees: { orderBy: { name: "asc" }, select: { id: true, name: true, status: true } },
} satisfies Prisma.PpmPlanSelect;
type GeneratorPlan = Prisma.PpmPlanGetPayload<{ select: typeof PLAN_SELECT }>;

// The plan with its tasks, assets and assignees, read INSIDE the generator's transaction one query at a time.
// One Prisma call selecting several relations runs one query per relation IN PARALLEL; on a transaction's single
// connection that is "client.query() while already executing a query" (pg warns now, pg@9 will refuse). So: the plan
// without relations, then each relation in its own call (a call with one relation is sequential).
async function loadPlan(tx: Prisma.TransactionClient, id: string): Promise<GeneratorPlan | null> {
    const { tasks: _t, assets: _a, assignees: _s, ...scalars } = PLAN_SELECT;
    const plan = await tx.ppmPlan.findUnique({ where: { id }, select: scalars });
    if (!plan) return null;
    const tasks = await tx.ppmPlan.findUniqueOrThrow({ where: { id }, select: { tasks: PLAN_SELECT.tasks } });
    const assets = await tx.ppmPlan.findUniqueOrThrow({ where: { id }, select: { assets: PLAN_SELECT.assets } });
    const assignees = await tx.ppmPlan.findUniqueOrThrow({ where: { id }, select: { assignees: PLAN_SELECT.assignees } });
    return { ...plan, ...tasks, ...assets, ...assignees };
}

// Asset statuses that still get maintenance
const SERVICEABLE = ["ACTIVE", "UNDER_MAINTENANCE"];
const ASSET_STATUS_LABEL: Record<string, string> = { OUT_OF_SERVICE: "out of service", DISPOSED: "disposed" };

export type RunResult = { plans: number; workOrders: string[] };

@Injectable()
export class PpmGeneratorService {
    private readonly logger = new Logger("PpmGenerator");

    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService, // core: company time zone
        private readonly workOrders: WorkOrdersService, // same module: creates the work orders
        private readonly subscriptions: SubscriptionsService, // core: is "maintenance" in the company's plan?
    ) { }

    // Scheduler: every ACTIVE company that has the maintenance module today, each with its own "today"
    // (suspended companies and companies without the module are skipped; their plans stay as they are)
    async runAll(): Promise<RunResult> {
        const companies = await this.prisma.company.findMany({ where: { status: "ACTIVE" }, select: { code: true } });
        const total: RunResult = { plans: 0, workOrders: [] };
        for (const c of companies) {
            if (!(await this.subscriptions.hasModule(c.code, "maintenance"))) continue;
            const result = await this.runCompany(c.code, await this.settings.companyToday(c.code));
            total.plans += result.plans;
            total.workOrders.push(...result.workOrders);
        }
        return total;
    }

    // ACTIVE plans of one company (optionally limited, e.g. to the caller's scope) that may be due by "today".
    // One failing plan is logged and doesn't stop the others.
    async runCompany(companyCode: string, today: Date, where: Prisma.PpmPlanWhereInput = {}): Promise<RunResult> {
        const candidates = await this.prisma.ppmPlan.findMany({
            // leadDays is at most 90 → nothing further than that can be due
            where: { AND: [{ company: { code: companyCode }, status: "ACTIVE", nextDueDate: { lte: addDays(today, 90) } }, where] },
            orderBy: { planNumber: "asc" },
            select: { id: true, planNumber: true },
        });

        const result: RunResult = { plans: 0, workOrders: [] };
        for (const plan of candidates) {
            try {
                const created = await this.runPlan(plan.id, today);
                if (created.length) {
                    result.plans++;
                    result.workOrders.push(...created);
                }
            } catch (e) {
                this.logger.error(`${companyCode} ${plan.planNumber}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return result;
    }

    // One plan → numbers of the work orders made. force = "Generate now": the next due date, even before its create-on date.
    // A clash on the WO number (someone created a work order at the same moment) is retried once.
    async runPlan(planId: string, today: Date, force = false): Promise<string[]> {
        return withCodeRetry(() => this.prisma.$transaction((tx) => this.generate(tx, planId, today, force)));
    }

    // ---------- Private helpers ----------

    private async generate(tx: Prisma.TransactionClient, planId: string, today: Date, force: boolean): Promise<string[]> {
        const plan = await loadPlan(tx, planId);
        if (!plan || plan.status !== "ACTIVE") return [];

        const schedule: Schedule = { frequencyUnit: plan.frequencyUnit, interval: plan.interval, startDate: plan.startDate };
        const planNotes: string[] = [];
        const dates = this.datesToCreate(plan, schedule, today, force, planNotes);
        if (dates.length === 0) return [];

        // Claim the run: move nextDueDate on only if nobody else did (a parallel run then gets count 0 and stops)
        const last = dates[dates.length - 1];
        const claimed = await tx.ppmPlan.updateMany({
            where: { id: plan.id, status: "ACTIVE", nextDueDate: plan.nextDueDate },
            data: { nextDueDate: occurrence(schedule, indexOnOrAfter(schedule, addDays(last, 1))), lastRunAt: new Date() },
        });
        if (claimed.count === 0) return [];

        // Assets that still get maintenance; the others are noted
        const serviceable = plan.assets.filter((a) => SERVICEABLE.includes(a.status));
        const skipped = plan.assets.filter((a) => !SERVICEABLE.includes(a.status));
        if (skipped.length) planNotes.push(`Skipped ${skipped.map((a) => `${a.assetCode} (${ASSET_STATUS_LABEL[a.status]})`).join(", ")}`);
        if (plan.assets.length > 0 && serviceable.length === 0) planNotes.push("No work order created: none of the plan's assets is in service");

        const made: string[] = [];
        for (const due of dates) {
            for (const target of this.targets(plan, serviceable)) {
                // notes = problems (also shown on the plan); info = timeline only
                const { assignees, notes, info } = await this.assignees(tx, plan);
                planNotes.push(...notes);

                // The plan's previous work order (same asset in PER_ASSET mode) still open?
                const previous = await tx.workOrder.findFirst({
                    where: { ppmPlanId: plan.id, status: { in: OPEN_STATUSES }, dueDate: { lt: due }, ...(target.assetId && plan.workOrderMode === "PER_ASSET" ? { assetId: target.assetId } : {}) },
                    orderBy: { dueDate: "desc" },
                    select: { woNumber: true },
                });

                const created = await this.workOrders.createFromPlan(tx, {
                    companyId: plan.companyId,
                    ppmPlanId: plan.id,
                    planNumber: plan.planNumber,
                    ppmKey: `${plan.id}:${isoDate(due)}:${target.assetId ?? "-"}`,
                    title: target.title,
                    description: target.description,
                    categoryId: plan.workOrderCategoryId,
                    priority: plan.priority,
                    buildingId: plan.buildingId,
                    levelId: plan.levelId,
                    unitId: plan.unitId,
                    assetId: target.assetId,
                    ppmAssetIds: target.ppmAssetIds,
                    dueDate: due,
                    estimatedMinutes: plan.estimatedMinutes,
                    assignees,
                    tasks: plan.tasks.map((t) => t.title),
                    previousOpen: previous?.woNumber ?? null,
                    notes: [...info, ...notes],
                    needsAppointment: plan.needsAppointment,
                });
                made.push(created.woNumber);
            }
        }

        // What the generator skipped, shown on the plan page (null = nothing to report)
        await tx.ppmPlan.update({ where: { id: plan.id }, data: { lastRunNote: planNotes.length ? [...new Set(planNotes)].join(" · ") : null } });
        return made;
    }

    // Due dates to create now (oldest first): the latest missed one + the next one inside its lead time
    private datesToCreate(plan: GeneratorPlan, schedule: Schedule, today: Date, force: boolean, notes: string[]): Date[] {
        const kNext = indexOnOrAfter(schedule, plan.nextDueDate);
        let dates: Date[];

        if (force) {
            dates = [occurrence(schedule, kNext)];
        } else {
            // First due date on or after today — never before the next one still to generate
            const kToday = Math.max(indexOnOrAfter(schedule, today), kNext);
            dates = [];
            if (kToday > kNext) {
                // Due dates already in the past: keep only the latest one
                const missed = kToday - 1 - kNext;
                if (missed > 0) notes.push(`Skipped ${missed} missed due date(s) before ${isoDate(occurrence(schedule, kToday - 1))}`);
                dates.push(occurrence(schedule, kToday - 1));
            }
            const next = occurrence(schedule, kToday);
            if (addDays(next, -plan.leadDays) <= today) dates.push(next);
        }
        return dates.filter((d) => !plan.endDate || d <= plan.endDate);
    }

    // Work orders for one due date: per asset, one listing all assets, or one for the place
    private targets(plan: GeneratorPlan, serviceable: GeneratorPlan["assets"]) {
        const base = { title: plan.title, description: plan.description, assetId: null as string | null, ppmAssetIds: [] as string[] };
        if (plan.assets.length === 0) return [base];
        if (serviceable.length === 0) return [];
        if (plan.workOrderMode === "PER_ASSET") {
            return serviceable.map((a) => ({ ...base, title: `${plan.title} — ${a.assetCode}`.slice(0, 150), assetId: a.id }));
        }
        // SINGLE: one asset → the normal asset field; several → listed on the work order
        if (serviceable.length === 1) return [{ ...base, assetId: serviceable[0].id }];
        const list = `Assets: ${serviceable.map((a) => `${a.assetCode} ${a.name}`).join(", ")}`;
        return [{ ...base, description: plan.description ? `${plan.description}\n\n${list}` : list, ppmAssetIds: serviceable.map((a) => a.id) }];
    }

    // Named ACTIVE staff, or the least-busy ACTIVE staff with the skill who works in the building
    private async assignees(tx: Prisma.TransactionClient, plan: GeneratorPlan) {
        const notes: string[] = [];
        const info: string[] = [];
        if (plan.assignmentMode === "STAFF") {
            const active = plan.assignees.filter((s) => s.status === "ACTIVE");
            const inactive = plan.assignees.filter((s) => s.status !== "ACTIVE");
            if (inactive.length) notes.push(`Skipped inactive staff: ${inactive.map((s) => s.name).join(", ")}`);
            if (active.length === 0) notes.push("No active assignee — left unassigned");
            return { assignees: active.map(({ id, name }) => ({ id, name })), notes, info };
        }

        const candidates = await tx.staff.findMany({
            where: { companyId: plan.companyId, status: "ACTIVE", skills: { has: plan.skill ?? "" }, buildings: { some: { id: plan.buildingId } } },
            select: { id: true, name: true, employeeId: true, _count: { select: { workOrders: { where: { status: { in: OPEN_STATUSES } } } } } },
        });
        if (candidates.length === 0) {
            notes.push(`No active staff with the skill ${plan.skill} in this building — left unassigned`);
            return { assignees: [], notes, info };
        }
        // Fewest open work orders first; same load → lowest employee ID (stable choice)
        candidates.sort((a, b) => a._count.workOrders - b._count.workOrders || a.employeeId.localeCompare(b.employeeId));
        const pick = candidates[0];
        info.push(`Assigned by skill ${plan.skill}: ${pick.name} had the fewest open work orders (${pick._count.workOrders})`);
        return { assignees: [{ id: pick.id, name: pick.name }], notes, info };
    }
}
