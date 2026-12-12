/**
 * File: src/maintenance/dashboard/maintenance-dashboard.service.ts
 * Purpose: Asset & Maintenance part of the home dashboard (Maintenance module). NO new formulas: every number comes
 *          from the code the lists and reports already use, so a dashboard number always equals the list it links to:
 *          - work orders: workOrderListWhere() (open / overdue / due today / completed this month / checklist) +
 *            workOrderScopeFilter + the work-order clock (company time zone)
 *          - work requests: workRequestScopeFilter + the list's status filter ("waiting" = SUBMITTED + APPROVED)
 *          - PPM due in 7 days: PpmService.findAll({ due: "week" }) (the plans' dueThisWeek)
 *          - PPM compliance this month: ReportsService.ppmComplianceTotal() (= the PPM Compliance report for the month)
 *          - low / out of stock: PartsService.findAll({ stock: LOW,OUT }) (stockStatus) · warranties: AssetsService
 *            (asset-rules.ts) · under maintenance: the assets list's status filter
 *          - trend: created vs completed per day (report-math periods, company time zone)
 *          - tenant visits (Step 35): AppointmentsService.dashboardLists() = the Appointments list's quick views
 *            ("to book" with work-orders.edit, "today" with work-orders.view; work-order scope)
 *          - DLP (Step 36): overdue defects = defectListWhere({ overdue }) (= /defects?overdue=1); defects with contractors
 *            = the list's status filter SENT / INSPECTED / REOPENED / RECTIFIED grouped by contractor (same statuses in the
 *            links); DLP periods ending ≤ 60 days / ended but not closed = DlpPeriodsService.findAll's alert (dlp-rules.ts)
 *          Sections by data scope and permission (a missing section = not allowed):
 *            scope all / assigned → "company": kpis, trend, lists (each KPI / list only with its view permission;
 *            requests to review need work-requests.approve)
 *            scope own → "own": myWork (work-orders.view, today's visits first), myRequests (work-requests.view)
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { actorCan, DataScopeService, type DataScope } from "../../auth/data-scope.js";
import { addDays, zonedMidnight } from "../../common/time-zone.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { AppointmentsService } from "../appointments/appointments.service.js";
import { AssetsService } from "../assets/assets.service.js";
import { defectListWhere, defectScopeFilter } from "../defects/defect-scope.js";
import { DlpPeriodsService } from "../dlp-periods/dlp-periods.service.js";
import { PartsService } from "../parts/parts.service.js";
import { PpmService } from "../ppm/ppm.service.js";
import { periodLabel, periodsBetween, isOverdue } from "../reports/report-math.js";
import { localDate, ReportsService } from "../reports/reports.service.js";
import { OPEN_STATUSES } from "../work-orders/work-order-status.js";
import type { WorkOrderFilterDto } from "../work-orders/work-order.schema.js";
import { workOrderListWhere, workOrderScopeFilter, WorkOrdersService, type WorkOrderClock } from "../work-orders/work-orders.service.js";
import { workRequestScopeFilter } from "../work-requests/work-requests.service.js";

// Rows of each "top" list and days of the trend chart
export const TOP_ROWS = 5;
export const TREND_DAYS = 30;

// "Waiting for review" = the requests a reviewer can still act on (same as the report's "Waiting")
const WAITING = ["SUBMITTED", "APPROVED"] as const;

// Defects "with contractors" (Step 36): sent and not verified yet — the dashboard links use the same list
export const WITH_CONTRACTOR = ["SENT", "INSPECTED", "REOPENED", "RECTIFIED"] as const;

@Injectable()
export class MaintenanceDashboardService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: scope + permissions
        private readonly settings: SettingsService, // core: company time zone
        private readonly workOrders: WorkOrdersService, // the work-order clock (today / month start)
        private readonly ppm: PpmService, // plans due this week (dueThisWeek)
        private readonly parts: PartsService, // stock states (stockStatus)
        private readonly assets: AssetsService, // warranty (asset-rules.ts)
        private readonly reports: ReportsService, // PPM compliance (same as the report)
        private readonly appointments: AppointmentsService, // tenant visits (Step 35, same quick views as the list)
        private readonly periods: DlpPeriodsService, // DLP periods ending / ended (Step 36, dlp-rules.ts)
    ) { }

    // GET /maintenance/dashboard
    async dashboard(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const can = (p: string) => actorCan(actor, p);
        const company = await this.prisma.company.findUnique({ where: { code: companyCode }, select: { id: true } });
        if (!company) throw new NotFoundException("Company not found");
        const [clock, general] = await Promise.all([this.workOrders.clock(companyCode), this.settings.getSetting(companyCode, "general")]);
        const ctx: Ctx = {
            companyCode,
            companyId: company.id,
            userId,
            tz: general.timezone,
            clock,
            todayIso: clock.today.toISOString().slice(0, 10),
            scope: actor.scope,
            woBase: [{ companyId: company.id }, workOrderScopeFilter(actor.scope)],
            wrBase: [{ companyId: company.id }, workRequestScopeFilter(actor.scope)],
        };

        // Technicians, requesters (scope own): only their own work — never company-wide numbers
        if (actor.scope.kind === "own") {
            const [myWork, myRequests] = await Promise.all([
                can("work-orders.view") ? this.myWork(ctx) : undefined,
                can("work-requests.view") ? this.myRequests(ctx, can("work-requests.create")) : undefined,
            ]);
            return { view: "own" as const, today: ctx.todayIso, myWork, myRequests };
        }

        const [kpis, trend, lists, visits, dlp] = await Promise.all([
            this.kpis(ctx, can),
            can("work-orders.view") ? this.trend(ctx) : undefined,
            this.lists(ctx, can),
            // Tenant visits: "to book" for those who book (work-orders.edit), "today" for every work-order viewer
            can("work-orders.view") ? this.appointments.dashboardLists(companyCode, actor.scope, TOP_ROWS, { toBook: can("work-orders.edit"), today: true }) : undefined,
            // DLP (Step 36): each part only with its view permission
            can("defects.view") || can("dlp-periods.view") ? this.dlp(ctx, can) : undefined,
        ]);
        return { view: "company" as const, today: ctx.todayIso, kpis, trend, lists, visits, dlp };
    }

    // ---------- Company view ----------

    // KPI tiles (each only with its permission → undefined)
    private async kpis(ctx: Ctx, can: (p: string) => boolean) {
        const wo = can("work-orders.view");
        const monthFrom = `${ctx.todayIso.slice(0, 7)}-01`;
        const monthTo = addDays(addDays(monthFrom, 32).slice(0, 7) + "-01", -1); // last day of this month
        const [openWorkOrders, overdue, dueToday, completedThisMonth, ppm, waitingReview, underMaintenance, stock] = await Promise.all([
            wo ? this.countWorkOrders(ctx, { status: [...OPEN_STATUSES] }) : undefined,
            wo ? this.countWorkOrders(ctx, { overdue: "true" }) : undefined,
            wo ? this.countWorkOrders(ctx, { due: "today" }) : undefined,
            wo ? this.countWorkOrders(ctx, { completed: "month" }) : undefined,
            can("ppm.view") ? this.reports.ppmComplianceTotal(ctx.companyCode, ctx.userId, monthFrom, monthTo) : undefined,
            can("work-requests.approve") ? this.prisma.workRequest.count({ where: { AND: [...ctx.wrBase, { status: { in: [...WAITING] } }] } }) : undefined,
            can("assets.view") ? this.assets.findAll(ctx.companyCode, { status: "UNDER_MAINTENANCE" }).then((a) => a.length) : undefined,
            can("spare-parts.view") ? this.parts.findAll(ctx.companyCode, { stock: ["LOW", "OUT"] }).then((r) => r.stats) : undefined,
        ]);
        return {
            openWorkOrders,
            overdue,
            dueToday,
            completedThisMonth,
            ppmCompliance: ppm && { value: ppm.compliance, onTime: ppm.onTime, due: ppm.planned - ppm.cancelled - ppm.upcoming, from: monthFrom, to: monthTo },
            waitingReview,
            underMaintenance,
            stock: stock && { low: stock.low, out: stock.out },
        };
    }

    // Work orders created vs completed per day, last 30 days (company time zone)
    private async trend(ctx: Ctx) {
        const from = addDays(ctx.todayIso, -(TREND_DAYS - 1));
        const since = zonedMidnight(from, ctx.tz);
        const [created, completed] = await Promise.all([
            this.prisma.workOrder.findMany({ where: { AND: [...ctx.woBase, { createdAt: { gte: since } }] }, select: { createdAt: true } }),
            this.prisma.workOrder.findMany({ where: { AND: [...ctx.woBase, { completedAt: { gte: since }, status: { in: ["COMPLETED", "CLOSED"] } }] }, select: { completedAt: true } }),
        ]);
        const days = new Map(periodsBetween(from, ctx.todayIso, "day").map((d) => [d, { date: d, label: periodLabel(d, "day"), created: 0, completed: 0 }]));
        for (const w of created) {
            const day = days.get(localDate(w.createdAt, ctx.tz));
            if (day) day.created++;
        }
        for (const w of completed) {
            const day = w.completedAt ? days.get(localDate(w.completedAt, ctx.tz)) : undefined;
            if (day) day.completed++;
        }
        const list = [...days.values()];
        return { from, to: ctx.todayIso, days: list, created: created.length, completed: completed.length };
    }

    // Top-5 lists + their full counts (each only with its permission)
    private async lists(ctx: Ctx, can: (p: string) => boolean) {
        const [overdueWorkOrders, requestsToReview, ppmDue, lowStock, warranties] = await Promise.all([
            can("work-orders.view") ? this.overdueList(ctx) : undefined,
            can("work-requests.approve") ? this.reviewList(ctx) : undefined,
            can("ppm.view") ? this.ppmDueList(ctx) : undefined,
            can("spare-parts.view") ? this.lowStockList(ctx) : undefined,
            can("assets.view") ? this.warrantyList(ctx) : undefined,
        ]);
        return { overdueWorkOrders, requestsToReview, ppmDue, lowStock, warranties };
    }

    // Overdue work orders, most overdue first
    private async overdueList(ctx: Ctx) {
        const where = this.workOrderWhere(ctx, { overdue: "true" });
        const [total, rows] = await Promise.all([
            this.prisma.workOrder.count({ where }),
            this.prisma.workOrder.findMany({ where, orderBy: [{ dueDate: "asc" }, { woNumber: "asc" }], take: TOP_ROWS, select: WO_ROW }),
        ]);
        return { total, rows: rows.map((w) => toWoRow(w, ctx.clock)) };
    }

    // Requests waiting for review, oldest first (they have waited longest)
    private async reviewList(ctx: Ctx) {
        const where: Prisma.WorkRequestWhereInput = { AND: [...ctx.wrBase, { status: { in: [...WAITING] } }] };
        const [total, rows] = await Promise.all([
            this.prisma.workRequest.count({ where }),
            this.prisma.workRequest.findMany({
                where,
                orderBy: { createdAt: "asc" },
                take: TOP_ROWS,
                select: { id: true, requestNumber: true, title: true, status: true, createdAt: true, requesterName: true, building: { select: { name: true } } },
            }),
        ]);
        return { total, rows: rows.map(({ building, ...r }) => ({ ...r, buildingName: building.name })) };
    }

    // PPM plans due within 7 days (PpmService: dueThisWeek), soonest first
    private async ppmDueList(ctx: Ctx) {
        const { plans } = await this.ppm.findAll(ctx.companyCode, ctx.userId, { due: "week" });
        const sorted = [...plans].sort((a, b) => (a.upcomingDue?.getTime() ?? 0) - (b.upcomingDue?.getTime() ?? 0));
        return {
            total: plans.length,
            rows: sorted.slice(0, TOP_ROWS).map((p) => ({ id: p.id, planNumber: p.planNumber, title: p.title, upcomingDue: p.upcomingDue, buildingName: p.buildingName })),
        };
    }

    // Low / out-of-stock parts (PartsService: stockStatus), out of stock first
    private async lowStockList(ctx: Ctx) {
        const { parts } = await this.parts.findAll(ctx.companyCode, { stock: ["LOW", "OUT"] });
        const sorted = [...parts].sort((a, b) => (a.stockStatus === b.stockStatus ? a.onHand - b.onHand : a.stockStatus === "OUT" ? -1 : 1));
        return {
            total: parts.length,
            rows: sorted.slice(0, TOP_ROWS).map((p) => ({ id: p.id, partCode: p.partCode, name: p.name, onHand: p.onHand, minQuantity: p.minQuantity, unit: p.unit, stockStatus: p.stockStatus })),
        };
    }

    // Warranties expiring within 30 days (AssetsService: asset-rules.ts), soonest first
    private async warrantyList(ctx: Ctx) {
        const assets = await this.assets.findAll(ctx.companyCode, { warranty: "soon" });
        const sorted = [...assets].sort((a, b) => (a.warrantyDays ?? 0) - (b.warrantyDays ?? 0));
        return {
            total: assets.length,
            rows: sorted.slice(0, TOP_ROWS).map((a) => ({ id: a.id, assetCode: a.assetCode, name: a.name, warrantyExpiry: a.warrantyExpiry, warrantyDays: a.warrantyDays, buildingName: a.buildingName })),
        };
    }

    // ---------- DLP (Step 36) ----------

    private async dlp(ctx: Ctx, can: (p: string) => boolean) {
        const [overdueDefects, byContractor, periods] = await Promise.all([
            can("defects.view") ? this.overdueDefects(ctx) : undefined,
            can("defects.view") ? this.defectsByContractor(ctx) : undefined,
            can("dlp-periods.view") ? this.periodsEnding(ctx) : undefined,
        ]);
        return { overdueDefects, byContractor, periods };
    }

    // Overdue defects (with the contractor, past the fix-by date), most late first
    private async overdueDefects(ctx: Ctx) {
        const where: Prisma.DefectWhereInput = { AND: [{ companyId: ctx.companyId }, defectScopeFilter(ctx.scope), ...defectListWhere({ overdue: "true" }, ctx.clock.today)] };
        const [total, rows] = await Promise.all([
            this.prisma.defect.count({ where }),
            this.prisma.defect.findMany({
                where,
                orderBy: [{ targetDate: "asc" }, { defectNumber: "asc" }],
                take: TOP_ROWS,
                select: { id: true, defectNumber: true, title: true, targetDate: true, vendor: { select: { name: true } }, building: { select: { name: true } }, unit: { select: { number: true } } },
            }),
        ]);
        return {
            total,
            rows: rows.map(({ vendor, building, unit, targetDate, ...d }) => ({
                ...d,
                targetDate: targetDate ? targetDate.toISOString().slice(0, 10) : null,
                vendorName: vendor?.name ?? null,
                buildingName: building.name,
                unitNumber: unit?.number ?? null,
            })),
        };
    }

    // Defects with contractors (sent, not verified), per contractor — most first; overdue counted too
    private async defectsByContractor(ctx: Ctx) {
        const base: Prisma.DefectWhereInput[] = [{ companyId: ctx.companyId }, defectScopeFilter(ctx.scope), ...defectListWhere({ status: [...WITH_CONTRACTOR] }, ctx.clock.today)];
        const [open, late] = await Promise.all([
            this.prisma.defect.groupBy({ by: ["vendorId"], where: { AND: base }, _count: { _all: true } }),
            this.prisma.defect.groupBy({ by: ["vendorId"], where: { AND: [...base, ...defectListWhere({ overdue: "true" }, ctx.clock.today)] }, _count: { _all: true } }),
        ]);
        const ids = open.map((g) => g.vendorId).filter((id): id is string => !!id);
        const vendors = ids.length ? await this.prisma.vendor.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
        const name = new Map(vendors.map((v) => [v.id, v.name]));
        const lateBy = new Map(late.map((g) => [g.vendorId, g._count._all]));
        const rows = open
            .filter((g) => g.vendorId)
            .map((g) => ({ vendorId: g.vendorId!, vendorName: name.get(g.vendorId!) ?? "—", open: g._count._all, overdue: lateBy.get(g.vendorId) ?? 0 }))
            .sort((a, b) => b.open - a.open || b.overdue - a.overdue || a.vendorName.localeCompare(b.vendorName));
        return { total: rows.reduce((sum, r) => sum + r.open, 0), statuses: [...WITH_CONTRACTOR], rows: rows.slice(0, TOP_ROWS) };
    }

    // DLP periods ending in ≤ 60 days (soonest first) + how many ended but are still open (= /dlp-periods?alert=…)
    private async periodsEnding(ctx: Ctx) {
        const periods = await this.periods.findAll(ctx.companyCode, ctx.userId, {});
        const ending = periods.filter((p) => p.dlpAlert === "ending").sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0));
        return {
            total: ending.length,
            ended: periods.filter((p) => p.dlpAlert === "ended").length,
            rows: ending.slice(0, TOP_ROWS).map((p) => ({ id: p.id, code: p.code, buildingName: p.buildingName, vendorName: p.vendorName, endDate: p.endDate.toISOString().slice(0, 10), daysLeft: p.daysLeft, openDefects: p.openDefects })),
        };
    }

    // ---------- Own view ----------

    // "My work": the work orders assigned to me (workOrderScopeFilter "own")
    private async myWork(ctx: Ctx) {
        const open = this.workOrderWhere(ctx, { status: [...OPEN_STATUSES] });
        const [dueToday, overdue, inProgress, checklists, next, visits] = await Promise.all([
            this.countWorkOrders(ctx, { due: "today" }),
            this.countWorkOrders(ctx, { overdue: "true" }),
            this.countWorkOrders(ctx, { status: ["IN_PROGRESS"] }),
            this.countWorkOrders(ctx, { checklist: "open" }),
            // Next 5 by due date (no due date last)
            this.prisma.workOrder.findMany({ where: open, orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { woNumber: "asc" }], take: TOP_ROWS, select: WO_ROW }),
            // Today's tenant visits on my work orders (shown first in "My work")
            this.appointments.dashboardLists(ctx.companyCode, ctx.scope, TOP_ROWS, { toBook: false, today: true }),
        ]);
        return { dueToday, overdue, inProgress, checklists, next: next.map((w) => toWoRow(w, ctx.clock)), visitsToday: visits.today };
    }

    // "My requests": open ones + the latest 5 (workRequestScopeFilter "own" = sent by me)
    private async myRequests(ctx: Ctx, canCreate: boolean) {
        const [open, latest] = await Promise.all([
            this.prisma.workRequest.count({ where: { AND: [...ctx.wrBase, { status: { in: [...WAITING] } }] } }),
            this.prisma.workRequest.findMany({ where: { AND: ctx.wrBase }, orderBy: { createdAt: "desc" }, take: TOP_ROWS, select: { id: true, requestNumber: true, title: true, status: true, createdAt: true } }),
        ]);
        return { open, latest, canCreate };
    }

    // ---------- Helpers ----------

    // Company + scope + the list's own filters (workOrderListWhere)
    private workOrderWhere(ctx: Ctx, filter: Partial<WorkOrderFilterDto>): Prisma.WorkOrderWhereInput {
        return { AND: [...ctx.woBase, ...workOrderListWhere(filter, ctx.clock)] };
    }

    private countWorkOrders(ctx: Ctx, filter: Partial<WorkOrderFilterDto>) {
        return this.prisma.workOrder.count({ where: this.workOrderWhere(ctx, filter) });
    }
}

// Everything the sections share
type Ctx = {
    companyCode: string;
    companyId: string;
    userId: string;
    tz: string;
    clock: WorkOrderClock;
    todayIso: string;
    scope: DataScope; // the actor's data scope (tenant visits)
    woBase: Prisma.WorkOrderWhereInput[]; // company + work-order scope
    wrBase: Prisma.WorkRequestWhereInput[]; // company + work-request scope
};

// A work-order row of the lists
const WO_ROW = { id: true, woNumber: true, title: true, status: true, priority: true, dueDate: true, building: { select: { name: true } } } satisfies Prisma.WorkOrderSelect;

const toWoRow = ({ building, ...w }: Prisma.WorkOrderGetPayload<{ select: typeof WO_ROW }>, clock: WorkOrderClock) => ({
    ...w,
    dueDate: w.dueDate ? w.dueDate.toISOString().slice(0, 10) : null, // plain date
    buildingName: building.name,
    overdue: isOverdue(w, clock.today),
});
