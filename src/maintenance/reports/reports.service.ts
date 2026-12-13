/**
 * File: src/maintenance/reports/reports.service.ts
 * Purpose: The 7 Maintenance reports, computed in the API (Maintenance module):
 *          work orders summary, technician performance, PPM compliance, assets, spare parts, work requests,
 *          contractor defects (DLP, Step 36: defects reported in the period, defectScopeFilter, contractor performance).
 *          - Every query is filtered by the company AND the user's data scope, with the SAME filters as the lists:
 *            work orders → workOrderScopeFilter (PPM work orders and parts used too), work requests →
 *            workRequestScopeFilter, assets → assigned buildings / "own" = assets on my work orders.
 *            Spare-part stock is company-wide reference data (CLAUDE.md §3.1-10); movements linked to a work order
 *            follow the work-order scope, other movements (receipts, counts, transfers) only for scope all / assigned.
 *          - Counts use Prisma groupBy / count; durations, periods and rates come from report-math.ts (pure, tested).
 *          - Dates: "from" / "to" are plain dates in the company time zone (timestamps via zonedDayRange; due dates
 *            compared as plain dates); "today" = the company's today (overdue = same rule as the work-order list).
 *          - Every report returns the shared ReportResult shape; export() turns it into Excel and logs an EXPORT row.
 */
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { AssetStatus, DefectStatus, Prisma, WorkOrderStatus, WorkRequestStatus } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService, type Actor } from "../../auth/data-scope.js";
import { zonedDayRange } from "../../common/time-zone.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { defectScopeFilter } from "../defects/defect-scope.js";
import { isDefectOverdue } from "../defects/defect-rules.js";
import { DEFECT_STATUS_LABEL } from "../defects/defect-status.js";
import { round2, stockStatus, UNIT_LABEL } from "../parts/stock-math.js";
import { STATUS_LABEL } from "../work-orders/work-order-status.js";
import { workOrderScopeFilter } from "../work-orders/work-orders.service.js";
import { REQUEST_STATUS_LABEL } from "../work-requests/work-request-status.js";
import { workRequestScopeFilter } from "../work-requests/work-requests.service.js";
import {
    averageHours,
    contractorPerformance,
    countBy,
    defectFigures,
    isFinished,
    isOpen,
    isOverdue,
    maintenanceCost,
    partsCost,
    percent,
    ppmCompliance,
    technicianPerformance,
    type DefectReportRow,
} from "./report-math.js";
import type { ReportKey, ReportFilterDto } from "./reports.schema.js";
import type { ReportCell, ReportResult, ReportTable } from "../../reports/report.types.js";
import { buildReportWorkbook } from "../../reports/reports-xlsx.js";

// Most rows in one report table (the rest is counted in totalRows)
export const MAX_TABLE_ROWS = 1000;

// Labels used in the reports
const PRIORITY_LABEL: Record<string, string> = { LOW: "Low", MEDIUM: "Medium", HIGH: "High", URGENT: "Urgent" };
const ASSET_STATUS_LABEL: Record<AssetStatus, string> = { ACTIVE: "Active", UNDER_MAINTENANCE: "Under maintenance", OUT_OF_SERVICE: "Out of service", DISPOSED: "Disposed" };
const STOCK_LABEL = { IN_STOCK: "In stock", LOW: "Low stock", OUT: "Out of stock" } as const;
const MOVE_LABEL: Record<string, string> = { RECEIVE: "Receive", ISSUE: "Issue", RETURN: "Return", ADJUST: "Count", TRANSFER: "Transfer" };

const REPORT_TITLE: Record<ReportKey, string> = {
    "work-orders": "Work Orders Summary",
    technicians: "Technician Performance",
    ppm: "PPM Compliance",
    assets: "Assets",
    parts: "Spare Parts",
    "work-requests": "Work Requests",
    defects: "Contractor Defects (DLP)",
};

const SEVERITY_LABEL: Record<string, string> = { LOW: "Low", MEDIUM: "Medium", HIGH: "High", CRITICAL: "Critical" };

// Everything a report needs about the request
type Ctx = {
    companyId: string;
    actor: Actor;
    tz: string;
    today: Date; // company today, UTC midnight (like @db.Date)
    todayIso: string;
    range: { gte?: Date; lt?: Date }; // createdAt-style timestamps in the company time zone
    filter: ReportFilterDto;
    filterLabels: { label: string; value: string }[];
};

@Injectable()
export class ReportsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: data scope
        private readonly settings: SettingsService, // core: company time zone / today
        private readonly audit: AuditService, // core: EXPORT rows
    ) { }

    // ---------- Routes ----------

    // Lists for the filter bar, inside the user's scope (buildings, categories by type, technicians)
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const companyId = await this.companyId(companyCode);
        const scope = actor.scope;
        const buildingWhere: Prisma.BuildingWhereInput = { companyId, ...(scope.kind === "assigned" ? { id: { in: scope.buildingIds } } : {}) };
        const staffWhere: Prisma.StaffWhereInput = {
            companyId,
            ...(scope.kind === "assigned" ? { buildings: { some: { id: { in: scope.buildingIds } } } } : {}),
            ...(scope.kind === "own" ? { id: actor.staffId ?? "" } : {}),
        };
        const [buildings, categories, technicians, contractors] = await Promise.all([
            this.prisma.building.findMany({ where: buildingWhere, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
            this.prisma.category.findMany({ where: { companyId }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true } }),
            this.prisma.staff.findMany({ where: staffWhere, orderBy: { name: "asc" }, select: { id: true, name: true, employeeId: true } }),
            // Contractors = vendors with a DLP period (defects report, Step 36)
            this.prisma.vendor.findMany({ where: { companyId, dlpPeriods: { some: {} } }, orderBy: { name: "asc" }, select: { id: true, name: true, vendorCode: true } }),
        ]);
        return { buildings, categories, technicians, contractors };
    }

    // One report as data
    async run(companyCode: string, userId: string, key: ReportKey, filter: ReportFilterDto): Promise<ReportResult> {
        const ctx = await this.context(companyCode, userId, filter);
        const build = {
            "work-orders": () => this.workOrders(ctx),
            technicians: () => this.technicians(ctx),
            ppm: () => this.ppm(ctx),
            assets: () => this.assets(ctx),
            parts: () => this.parts(ctx),
            "work-requests": () => this.workRequests(ctx),
            defects: () => this.defects(ctx),
        }[key];
        const body = await build();
        return { key, title: REPORT_TITLE[key], generatedAt: new Date().toISOString(), timeZone: ctx.tz, filters: ctx.filterLabels, ...body };
    }

    // The same report as an .xlsx file; the export itself is audited (EXPORT)
    async export(companyCode: string, userId: string, key: ReportKey, filter: ReportFilterDto) {
        const result = await this.run(companyCode, userId, key, filter);
        const buffer = await buildReportWorkbook(result);
        await this.audit.log(this.prisma, {
            action: "EXPORT",
            entityType: AUDIT_ENTITY.report,
            entityCode: key,
            summary: `Exported the ${result.title} report (${filter.from} to ${filter.to}) to Excel`,
        });
        return { buffer, fileName: `${key}-report-${filter.from}-to-${filter.to}.xlsx` };
    }

    // ---------- 1. Work orders summary ----------

    private async workOrders(ctx: Ctx) {
        this.assertStatus(ctx, Object.keys(STATUS_LABEL));
        const where = this.workOrderWhere(ctx);
        const [byStatus, byPriority, byCategory, byBuilding, rows] = await Promise.all([
            this.prisma.workOrder.groupBy({ by: ["status"], where, _count: { _all: true } }),
            this.prisma.workOrder.groupBy({ by: ["priority"], where, _count: { _all: true } }),
            this.prisma.workOrder.groupBy({ by: ["categoryId"], where, _count: { _all: true } }),
            this.prisma.workOrder.groupBy({ by: ["buildingId"], where, _count: { _all: true } }),
            this.prisma.workOrder.findMany({ where, select: { status: true, buildingId: true, dueDate: true, createdAt: true, startedAt: true, completedAt: true } }),
        ]);
        const [categories, buildings] = await Promise.all([this.categoryNames(ctx.companyId), this.buildingNames(ctx.companyId)]);

        const total = rows.length;
        const completed = rows.filter((w) => isFinished(w.status)).length;
        const cancelled = rows.filter((w) => w.status === "CANCELLED").length;
        const overdue = rows.filter((w) => isOverdue(w, ctx.today)).length;
        const response = averageHours(rows.map((w) => ({ from: w.createdAt, to: w.startedAt })));
        const completion = averageHours(rows.map((w) => ({ from: w.createdAt, to: w.completedAt })));
        const count = (g: { _count: { _all: number } }) => g._count._all;
        const sorted = (items: { label: string; value: number }[]) => items.sort((a, b) => b.value - a.value);

        // Per building table
        const perBuilding = [...new Set(rows.map((w) => w.buildingId))].map((id) => {
            const list = rows.filter((w) => w.buildingId === id);
            const done = list.filter((w) => isFinished(w.status));
            return {
                building: buildings.get(id) ?? "—",
                total: list.length,
                open: list.filter((w) => isOpen(w.status)).length,
                completed: done.length,
                overdue: list.filter((w) => isOverdue(w, ctx.today)).length,
                avgResponse: averageHours(list.map((w) => ({ from: w.createdAt, to: w.startedAt }))),
                avgCompletion: averageHours(done.map((w) => ({ from: w.createdAt, to: w.completedAt }))),
            };
        });

        return {
            kpis: [
                { label: "Work orders", value: total, hint: "Created in the period", tone: "primary" as const },
                { label: "Open", value: rows.filter((w) => isOpen(w.status)).length, hint: "Open, in progress or on hold", tone: "indigo" as const },
                { label: "Completed", value: completed, hint: `${percent(completed, total - cancelled) ?? 0} % of the work (cancelled excluded)`, tone: "success" as const },
                { label: "Overdue", value: overdue, hint: "Open and past the due date", tone: "danger" as const },
                { label: "Avg response time", value: response, type: "hours" as const, hint: "Created → started", tone: "teal" as const },
                { label: "Avg completion time", value: completion, type: "hours" as const, hint: "Created → completed", tone: "purple" as const },
            ],
            bars: [
                { title: "By status", items: sorted(byStatus.map((g) => ({ label: STATUS_LABEL[g.status], value: count(g) }))) },
                { title: "By priority", items: sorted(byPriority.map((g) => ({ label: g.priority ? PRIORITY_LABEL[g.priority] : "No priority", value: count(g) }))) },
                { title: "By category", items: sorted(byCategory.map((g) => ({ label: g.categoryId ? (categories.get(g.categoryId) ?? "—") : "No category", value: count(g) }))) },
                { title: "By building", items: sorted(byBuilding.map((g) => ({ label: buildings.get(g.buildingId) ?? "—", value: count(g) }))) },
            ],
            tables: [
                table("By building", [
                    ["building", "Building"],
                    ["total", "Work orders", "number"],
                    ["open", "Open", "number"],
                    ["completed", "Completed", "number"],
                    ["overdue", "Overdue", "number"],
                    ["avgResponse", "Avg response", "hours"],
                    ["avgCompletion", "Avg completion", "hours"],
                ], perBuilding.sort((a, b) => b.total - a.total)),
            ],
        };
    }

    // ---------- 2. Technician performance ----------

    private async technicians(ctx: Ctx) {
        const where = this.workOrderWhere(ctx);
        const rows = await this.prisma.workOrder.findMany({ where, select: { status: true, dueDate: true, createdAt: true, completedAt: true, assignees: { select: { id: true } } } });
        // "own" scope: only my own line (colleagues on the same work orders are not shown)
        const only = ctx.actor.scope.kind === "own" ? (ctx.actor.staffId ?? "none") : ctx.filter.staffId;
        const perf = technicianPerformance(
            rows.map((w) => ({ ...w, assigneeIds: w.assignees.map((a) => a.id) })),
            ctx.today,
            only,
        );
        const staff = await this.prisma.staff.findMany({ where: { companyId: ctx.companyId, id: { in: perf.map((p) => p.staffId) } }, select: { id: true, name: true, employeeId: true } });
        const nameOf = new Map(staff.map((s) => [s.id, s]));
        const lines = perf.map((p) => ({ ...p, name: nameOf.get(p.staffId)?.name ?? "—", employeeId: nameOf.get(p.staffId)?.employeeId ?? "" }));

        const done = rows.filter((w) => isFinished(w.status) && w.assignees.some((a) => !only || a.id === only));
        const assigned = rows.filter((w) => w.assignees.some((a) => !only || a.id === only));
        return {
            kpis: [
                { label: "Technicians", value: lines.length, hint: "With work orders in the period", tone: "primary" as const },
                { label: "Work orders assigned", value: assigned.length, tone: "indigo" as const },
                { label: "Completed", value: done.length, tone: "success" as const },
                { label: "Overdue", value: assigned.filter((w) => isOverdue(w, ctx.today)).length, tone: "danger" as const },
                { label: "Avg completion time", value: averageHours(done.map((w) => ({ from: w.createdAt, to: w.completedAt }))), type: "hours" as const, tone: "purple" as const },
            ],
            bars: [{ title: "Completed work orders per technician", items: lines.slice(0, 15).map((l) => ({ label: l.name, value: l.completed })) }],
            tables: [
                table("Per technician", [
                    ["employeeId", "Employee ID"],
                    ["name", "Technician"],
                    ["assigned", "Assigned", "number"],
                    ["completed", "Completed", "number"],
                    ["open", "Open", "number"],
                    ["overdue", "Overdue", "number"],
                    ["avgCompletionHours", "Avg completion", "hours"],
                    ["completionRate", "Completion rate", "percent"],
                ], lines),
            ],
        };
    }

    // ---------- 3. PPM compliance ----------

    // PPM compliance of a period as ONE total (the dashboard's "PPM compliance this month") — the same rows and
    // the same maths as the PPM Compliance report, so both always show the same %.
    async ppmComplianceTotal(companyCode: string, userId: string, from: string, to: string) {
        const ctx = await this.context(companyCode, userId, { from, to, period: "month" });
        return ppmCompliance(await this.ppmRows(ctx), ctx.todayIso, from, to, "month").total;
    }

    private async ppm(ctx: Ctx) {
        this.assertStatus(ctx, Object.keys(STATUS_LABEL));
        const { filter } = ctx;
        const rows = await this.ppmWorkOrders(ctx);
        const toRow = (w: (typeof rows)[number]) => toPpmRow(w, ctx.tz);
        const { buckets, total } = ppmCompliance(rows.map(toRow), ctx.todayIso, filter.from, filter.to, filter.period);

        // Per plan (same maths on each plan's work orders)
        const plans = new Map<string, { plan: NonNullable<(typeof rows)[number]["ppmPlan"]>; list: typeof rows }>();
        for (const w of rows) if (w.ppmPlan) plans.set(w.ppmPlan.id, { plan: w.ppmPlan, list: [...(plans.get(w.ppmPlan.id)?.list ?? []), w] });
        const perPlan = [...plans.values()].map(({ plan, list }) => {
            const t = ppmCompliance(list.map(toRow), ctx.todayIso, filter.from, filter.to, filter.period).total;
            return { plan: plan.planNumber, href: `/ppm/${plan.id}`, title: plan.title, planned: t.planned, completed: t.completed, onTime: t.onTime, late: t.late, overdue: t.overdue, compliance: t.compliance };
        });

        const columns: [string, string, ReportTable["columns"][number]["type"]?][] = [
            ["planned", "Planned", "number"],
            ["completed", "Completed", "number"],
            ["onTime", "On time", "number"],
            ["late", "Late", "number"],
            ["overdue", "Overdue", "number"],
        ];
        return {
            kpis: [
                { label: "Planned", value: total.planned, hint: "PPM work orders due in the period", tone: "primary" as const },
                { label: "Completed", value: total.completed, hint: `${total.onTime} on time · ${total.late} late`, tone: "success" as const },
                { label: "Overdue", value: total.overdue, hint: "Due date passed, still open", tone: "danger" as const },
                { label: "Not due yet", value: total.upcoming, hint: "Not counted in the rate", tone: "indigo" as const },
                { label: "Compliance", value: total.compliance, type: "percent" as const, hint: "On time ÷ due work (cancelled excluded)", tone: "teal" as const },
            ],
            // Periods with no due work have no rate → left out of the bars (the table still lists them, rate "—")
            bars: [{ title: `Compliance per ${filter.period}`, type: "percent" as const, items: buckets.filter((b) => b.compliance !== null).map((b) => ({ label: b.label, value: b.compliance! })) }],
            tables: [
                table(`Per ${filter.period}`, [["label", filter.period === "month" ? "Month" : "Week"], ...columns, ["upcoming", "Not due yet", "number"], ["cancelled", "Cancelled", "number"], ["compliance", "Compliance", "percent"]], buckets),
                table("Per plan", [["plan", "Plan", undefined, "href"], ["title", "Title"], ...columns, ["compliance", "Compliance", "percent"]], perPlan.sort((a, b) => b.planned - a.planned)),
            ],
        };
    }

    // PPM work orders DUE in the period (plain dates), in the scope; category = the plan's PM category
    private ppmWorkOrders(ctx: Ctx) {
        const { filter } = ctx;
        const where: Prisma.WorkOrderWhereInput = {
            AND: [
                { companyId: ctx.companyId, ppmPlanId: { not: null }, dueDate: { gte: plain(filter.from), lte: plain(filter.to) } },
                workOrderScopeFilter(ctx.actor.scope),
                filter.buildingId ? { buildingId: filter.buildingId } : {},
                filter.categoryId ? { ppmPlan: { categoryId: filter.categoryId } } : {},
                filter.staffId ? { assignees: { some: { id: filter.staffId } } } : {},
                filter.status ? { status: filter.status as WorkOrderStatus } : {},
            ],
        };
        return this.prisma.workOrder.findMany({ where, select: { dueDate: true, status: true, completedAt: true, ppmPlan: { select: { id: true, planNumber: true, title: true } } } });
    }

    // The same rows as plain values for ppmCompliance()
    private async ppmRows(ctx: Ctx) {
        return (await this.ppmWorkOrders(ctx)).map((w) => toPpmRow(w, ctx.tz));
    }

    // ---------- 4. Assets ----------

    private async assets(ctx: Ctx) {
        this.assertStatus(ctx, Object.keys(ASSET_STATUS_LABEL));
        const { filter, actor } = ctx;
        const woScope = workOrderScopeFilter(actor.scope);
        // assigned → its buildings; own → assets on my work orders (directly or listed on a PPM work order)
        const scope: Prisma.AssetWhereInput =
            actor.scope.kind === "assigned"
                ? { buildingId: { in: actor.scope.buildingIds } }
                : actor.scope.kind === "own"
                  ? { OR: [{ workOrders: { some: woScope } }, { ppmWorkOrders: { some: woScope } }] }
                  : {};
        const where: Prisma.AssetWhereInput = {
            AND: [
                { companyId: ctx.companyId },
                scope,
                filter.buildingId ? { buildingId: filter.buildingId } : {},
                filter.categoryId ? { categoryId: filter.categoryId } : {},
                filter.status ? { status: filter.status as AssetStatus } : {},
            ],
        };
        const [byStatus, byCategory, byBuilding, assets] = await Promise.all([
            this.prisma.asset.groupBy({ by: ["status"], where, _count: { _all: true } }),
            this.prisma.asset.groupBy({ by: ["categoryId"], where, _count: { _all: true } }),
            this.prisma.asset.groupBy({ by: ["buildingId"], where, _count: { _all: true } }),
            this.prisma.asset.findMany({ where, orderBy: { assetCode: "asc" }, select: { id: true, assetCode: true, name: true, status: true, category: { select: { name: true } }, building: { select: { name: true } } } }),
        ]);
        const [categories, buildings] = await Promise.all([this.categoryNames(ctx.companyId), this.buildingNames(ctx.companyId)]);

        // Work orders on these assets created in the period (inside the work-order scope) + their parts cost.
        // Parts cost counts only for the work order's own asset (a PPM work order listing several assets has no single one).
        const ids = assets.map((a) => a.id);
        const orders = ids.length
            ? await this.prisma.workOrder.findMany({
                  where: { AND: [{ companyId: ctx.companyId, createdAt: ctx.range }, woScope, { OR: [{ assetId: { in: ids } }, { ppmAssets: { some: { id: { in: ids } } } }] }] },
                  select: { assetId: true, ppmAssets: { select: { id: true } }, parts: { select: { quantity: true, returnedQuantity: true, unitCost: true } } },
              })
            : [];
        const stats = new Map(ids.map((id) => [id, { orders: 0, cost: 0 }]));
        for (const wo of orders) {
            for (const id of new Set([wo.assetId, ...wo.ppmAssets.map((a) => a.id)])) {
                const s = id ? stats.get(id) : undefined;
                if (s) s.orders++;
            }
            const own = wo.assetId ? stats.get(wo.assetId) : undefined;
            if (own) own.cost = round2(own.cost + partsCost(wo.parts));
        }
        const rows = assets
            .map((a) => ({
                code: a.assetCode,
                href: `/assets/${a.id}`,
                name: a.name,
                category: a.category.name,
                building: a.building.name,
                status: ASSET_STATUS_LABEL[a.status],
                workOrders: stats.get(a.id)!.orders,
                partsCost: stats.get(a.id)!.cost,
            }))
            .sort((a, b) => b.workOrders - a.workOrders || b.partsCost - a.partsCost || a.code.localeCompare(b.code));

        const count = (g: { _count: { _all: number } }) => g._count._all;
        const statusCount = (s: AssetStatus) => count(byStatus.find((g) => g.status === s) ?? { _count: { _all: 0 } });
        return {
            kpis: [
                { label: "Assets", value: assets.length, tone: "primary" as const },
                { label: "Active", value: statusCount("ACTIVE"), tone: "success" as const },
                { label: "Under maintenance", value: statusCount("UNDER_MAINTENANCE"), tone: "warning" as const },
                { label: "Out of service", value: statusCount("OUT_OF_SERVICE"), tone: "danger" as const },
                { label: "Work orders on assets", value: orders.length, hint: "Created in the period", tone: "indigo" as const },
                { label: "Parts cost", value: round2(rows.reduce((s, r) => s + r.partsCost, 0)), type: "money" as const, hint: "Parts used on their work orders", tone: "purple" as const },
            ],
            bars: [
                { title: "By status", items: byStatus.map((g) => ({ label: ASSET_STATUS_LABEL[g.status], value: count(g) })).sort((a, b) => b.value - a.value) },
                { title: "By category", items: byCategory.map((g) => ({ label: categories.get(g.categoryId) ?? "—", value: count(g) })).sort((a, b) => b.value - a.value) },
                { title: "By building", items: byBuilding.map((g) => ({ label: buildings.get(g.buildingId) ?? "—", value: count(g) })).sort((a, b) => b.value - a.value) },
            ],
            tables: [
                table("Maintenance per asset", [
                    ["code", "Asset", undefined, "href"],
                    ["name", "Name"],
                    ["category", "Category"],
                    ["building", "Building"],
                    ["status", "Status"],
                    ["workOrders", "Work orders", "number"],
                    ["partsCost", "Parts cost", "money"],
                ], rows, "Work orders created in the period; most maintained first"),
            ],
        };
    }

    // ---------- 5. Spare parts ----------

    private async parts(ctx: Ctx) {
        const { filter, actor } = ctx;
        const categoryWhere = filter.categoryId ? { categoryId: filter.categoryId } : {};
        // Stock = company-wide reference data
        const parts = await this.prisma.part.findMany({
            where: { companyId: ctx.companyId, ...categoryWhere },
            orderBy: { partCode: "asc" },
            select: { id: true, partCode: true, name: true, unit: true, unitCost: true, minQuantity: true, status: true, category: { select: { name: true } }, stock: { select: { quantity: true } } },
        });
        const stockRows = parts.map((p) => {
            const onHand = round2(p.stock.reduce((s, r) => s + Number(r.quantity), 0));
            const state = stockStatus(onHand, Number(p.minQuantity));
            return {
                code: p.partCode,
                href: `/parts/${p.id}`,
                name: p.name,
                category: p.category.name,
                unit: UNIT_LABEL[p.unit],
                onHand,
                minQuantity: Number(p.minQuantity),
                unitCost: Number(p.unitCost),
                value: round2(onHand * Number(p.unitCost)),
                state,
                stock: STOCK_LABEL[state],
                active: p.status === "ACTIVE",
            };
        });
        const low = stockRows.filter((r) => r.active && r.state !== "IN_STOCK");

        // Movements in the period: work-order ones by the work-order scope; the others only for scope all / assigned
        const woScope = workOrderScopeFilter(actor.scope);
        const moveScope: Prisma.PartMovementWhereInput =
            actor.scope.kind === "all" ? {} : { OR: [{ workOrder: woScope }, ...(actor.scope.kind === "assigned" ? [{ workOrderId: null }] : [])] };
        const moveWhere: Prisma.PartMovementWhereInput = { AND: [{ companyId: ctx.companyId, createdAt: ctx.range }, moveScope, filter.categoryId ? { part: { categoryId: filter.categoryId } } : {}] };
        const [byType, moves, moveCount, lines] = await Promise.all([
            this.prisma.partMovement.groupBy({ by: ["type"], where: moveWhere, _count: { _all: true } }),
            this.prisma.partMovement.findMany({
                where: moveWhere,
                orderBy: { createdAt: "desc" },
                take: MAX_TABLE_ROWS,
                select: {
                    createdAt: true, type: true, quantity: true, unitCost: true, actorName: true, reference: true,
                    part: { select: { id: true, partCode: true, name: true, unit: true } },
                    store: { select: { name: true } },
                    toStore: { select: { name: true } },
                    workOrder: { select: { id: true, woNumber: true } },
                },
            }),
            this.prisma.partMovement.count({ where: moveWhere }),
            // Parts used: lines issued in the period on work orders in scope
            this.prisma.workOrderPart.findMany({
                where: { AND: [{ companyId: ctx.companyId, issuedAt: ctx.range }, { workOrder: woScope }, filter.categoryId ? { part: { categoryId: filter.categoryId } } : {}] },
                select: { quantity: true, returnedQuantity: true, unitCost: true, workOrder: { select: { id: true, woNumber: true, title: true, building: { select: { name: true } } } } },
            }),
        ]);

        // Parts used per work order
        const perWo = new Map<string, { wo: (typeof lines)[number]["workOrder"]; list: typeof lines }>();
        for (const l of lines) perWo.set(l.workOrder.id, { wo: l.workOrder, list: [...(perWo.get(l.workOrder.id)?.list ?? []), l] });
        const usedRows = [...perWo.values()]
            .map(({ wo, list }) => ({ wo: wo.woNumber, href: `/work-orders/${wo.id}`, title: wo.title, building: wo.building.name, lines: list.length, cost: partsCost(list) }))
            .sort((a, b) => b.cost - a.cost);

        return {
            kpis: [
                { label: "Parts", value: parts.length, tone: "primary" as const },
                { label: "Low stock", value: low.filter((r) => r.state === "LOW").length, hint: "At or below the reorder level", tone: "warning" as const },
                { label: "Out of stock", value: low.filter((r) => r.state === "OUT").length, tone: "danger" as const },
                { label: "Stock value", value: round2(stockRows.reduce((s, r) => s + r.value, 0)), type: "money" as const, hint: "On hand × unit cost", tone: "teal" as const },
                { label: "Movements", value: moveCount, hint: "In the period", tone: "indigo" as const },
                { label: "Parts used", value: round2(usedRows.reduce((s, r) => s + r.cost, 0)), type: "money" as const, hint: "Net cost on work orders in the period", tone: "purple" as const },
            ],
            bars: [
                { title: "Movements by type", items: byType.map((g) => ({ label: MOVE_LABEL[g.type], value: g._count._all })).sort((a, b) => b.value - a.value) },
                { title: "Stock status", items: (["IN_STOCK", "LOW", "OUT"] as const).map((s) => ({ label: STOCK_LABEL[s], value: stockRows.filter((r) => r.active && r.state === s).length })) },
            ],
            tables: [
                table("Low stock (at or below the reorder level)", [
                    ["code", "Part", undefined, "href"], ["name", "Name"], ["category", "Category"], ["onHand", "On hand", "number"], ["minQuantity", "Reorder level", "number"], ["unit", "Unit"], ["stock", "Status"],
                ], low),
                table("Parts used per work order", [["wo", "Work order", undefined, "href"], ["title", "Title"], ["building", "Building"], ["lines", "Lines", "number"], ["cost", "Net cost", "money"]], usedRows),
                {
                    ...table("Movements in the period", [
                        ["at", "Date", "date"], ["type", "Type"], ["part", "Part", undefined, "partHref"], ["store", "Store"], ["quantity", "Quantity", "number"], ["unitCost", "Unit cost", "money"], ["workOrder", "Work order", undefined, "woHref"], ["by", "By"],
                    ], moves.map((m) => ({
                        at: m.createdAt.toISOString(),
                        type: MOVE_LABEL[m.type],
                        part: `${m.part.partCode} ${m.part.name}`,
                        partHref: `/parts/${m.part.id}`,
                        store: m.toStore ? `${m.store.name} → ${m.toStore.name}` : m.store.name,
                        quantity: Number(m.quantity),
                        unitCost: m.unitCost === null ? null : Number(m.unitCost),
                        workOrder: m.workOrder?.woNumber ?? null,
                        woHref: m.workOrder ? `/work-orders/${m.workOrder.id}` : null,
                        by: m.actorName,
                    }))),
                    totalRows: moveCount > moves.length ? moveCount : undefined,
                },
                table("Current stock", [
                    ["code", "Part", undefined, "href"], ["name", "Name"], ["category", "Category"], ["onHand", "On hand", "number"], ["unit", "Unit"], ["unitCost", "Unit cost", "money"], ["value", "Value", "money"], ["stock", "Status"],
                ], stockRows),
            ],
        };
    }

    // ---------- 6. Work requests ----------

    private async workRequests(ctx: Ctx) {
        this.assertStatus(ctx, Object.keys(REQUEST_STATUS_LABEL));
        const { filter } = ctx;
        const where: Prisma.WorkRequestWhereInput = {
            AND: [
                { companyId: ctx.companyId, createdAt: ctx.range },
                workRequestScopeFilter(ctx.actor.scope),
                filter.buildingId ? { buildingId: filter.buildingId } : {},
                filter.categoryId ? { categoryId: filter.categoryId } : {},
                filter.status ? { status: filter.status as WorkRequestStatus } : {},
            ],
        };
        const [byStatus, rows] = await Promise.all([
            this.prisma.workRequest.groupBy({ by: ["status"], where, _count: { _all: true } }),
            this.prisma.workRequest.findMany({ where, select: { status: true, buildingId: true, createdAt: true, reviewedAt: true, workOrder: { select: { status: true, completedAt: true } } } }),
        ]);
        const buildings = await this.buildingNames(ctx.companyId);

        // Converted: request → conversion; closed: request → the work order completed
        const toConvert = (list: typeof rows) => averageHours(list.filter((r) => r.status === "CONVERTED").map((r) => ({ from: r.createdAt, to: r.reviewedAt })));
        const toClose = (list: typeof rows) => averageHours(list.filter((r) => r.workOrder && isFinished(r.workOrder.status)).map((r) => ({ from: r.createdAt, to: r.workOrder!.completedAt })));
        const countOf = (list: typeof rows, s: WorkRequestStatus) => list.filter((r) => r.status === s).length;
        const openOf = (list: typeof rows) => list.filter((r) => r.status === "SUBMITTED" || r.status === "APPROVED").length;

        const perBuilding = [...new Set(rows.map((r) => r.buildingId))].map((id) => {
            const list = rows.filter((r) => r.buildingId === id);
            return {
                building: buildings.get(id) ?? "—",
                total: list.length,
                open: openOf(list),
                converted: countOf(list, "CONVERTED"),
                rejected: countOf(list, "REJECTED"),
                cancelled: countOf(list, "CANCELLED"),
                avgConvert: toConvert(list),
                avgClose: toClose(list),
            };
        });
        const total = rows.length;
        return {
            kpis: [
                { label: "Requests", value: total, hint: "Sent in the period", tone: "primary" as const },
                { label: "Waiting", value: openOf(rows), hint: "Submitted or approved", tone: "warning" as const },
                { label: "Converted", value: countOf(rows, "CONVERTED"), hint: `${percent(countOf(rows, "CONVERTED"), total - countOf(rows, "CANCELLED")) ?? 0} % of the requests (withdrawn excluded)`, tone: "success" as const },
                { label: "Rejected", value: countOf(rows, "REJECTED"), tone: "danger" as const },
                { label: "Avg time to convert", value: toConvert(rows), type: "hours" as const, hint: "Sent → work order created", tone: "teal" as const },
                { label: "Avg time to close", value: toClose(rows), type: "hours" as const, hint: "Sent → work completed", tone: "purple" as const },
            ],
            bars: [
                { title: "By status", items: byStatus.map((g) => ({ label: REQUEST_STATUS_LABEL[g.status], value: g._count._all })).sort((a, b) => b.value - a.value) },
                { title: "By building", items: countBy(rows, (r) => buildings.get(r.buildingId) ?? "—") },
            ],
            tables: [
                table("By building", [
                    ["building", "Building"], ["total", "Requests", "number"], ["open", "Waiting", "number"], ["converted", "Converted", "number"],
                    ["rejected", "Rejected", "number"], ["cancelled", "Withdrawn", "number"], ["avgConvert", "Avg to convert", "hours"], ["avgClose", "Avg to close", "hours"],
                ], perBuilding.sort((a, b) => b.total - a.total)),
            ],
        };
    }

    // ---------- 7. Contractor defects (DLP, Step 36) ----------

    // Defects REPORTED in the period (plain dates), in the defect scope: figures per contractor (report-math), overdue list
    private async defects(ctx: Ctx) {
        this.assertStatus(ctx, Object.keys(DEFECT_STATUS_LABEL));
        const { filter } = ctx;
        const rows = await this.prisma.defect.findMany({
            where: {
                AND: [
                    { companyId: ctx.companyId, reportedOn: { gte: plain(filter.from), lte: plain(filter.to) } },
                    defectScopeFilter(ctx.actor.scope),
                    filter.buildingId ? { buildingId: filter.buildingId } : {},
                    filter.categoryId ? { categoryId: filter.categoryId } : {},
                    filter.vendorId ? { vendorId: filter.vendorId } : {},
                    filter.status ? { status: filter.status as DefectStatus } : {},
                ],
            },
            orderBy: { defectNumber: "asc" },
            select: {
                id: true,
                defectNumber: true,
                title: true,
                status: true,
                severity: true,
                eligible: true,
                eligibilityOverridden: true,
                reportedOn: true,
                sentAt: true,
                targetDate: true,
                rectifiedAt: true,
                reopenCount: true,
                backCharge: true,
                categoryId: true,
                building: { select: { name: true } },
                unit: { select: { number: true } },
                vendor: { select: { name: true } },
                workOrder: { select: { status: true, laborCost: true, parts: { select: { quantity: true, returnedQuantity: true, unitCost: true } } } },
            },
        });
        const categories = await this.categoryNames(ctx.companyId);

        // The pure rows of report-math (rectified day in the company time zone; back-charge = the work order's cost)
        const math: DefectReportRow[] = rows.map((d) => ({
            vendorName: d.vendor?.name ?? null,
            status: d.status,
            sentAt: d.sentAt,
            targetDate: d.targetDate,
            rectifiedAt: d.rectifiedAt,
            rectifiedOn: d.rectifiedAt ? localDate(d.rectifiedAt, ctx.tz) : null,
            reopenCount: d.reopenCount,
            backCharge: d.backCharge,
            backChargeCost: d.backCharge && d.workOrder ? maintenanceCost([d.workOrder]).total : 0,
        }));
        const total = defectFigures(math, ctx.today);
        const perContractor = contractorPerformance(math, ctx.today);
        const place = (d: (typeof rows)[number]) => [d.building.name, d.unit?.number].filter(Boolean).join(" / ");
        const eligibility = (d: (typeof rows)[number]) => (d.eligible === null ? "Not assessed" : d.eligible ? "Eligible" : "Not eligible") + (d.eligibilityOverridden ? " (override)" : "");
        const overdue = rows.filter((d) => isDefectOverdue(d.status, d.targetDate, ctx.today));
        const daysLate = (target: Date) => Math.round((ctx.today.getTime() - target.getTime()) / 86_400_000);

        return {
            kpis: [
                { label: "Reported", value: rows.length, type: "number" as const, hint: "In the period" },
                { label: "Eligible (DLP)", value: rows.filter((d) => d.eligible === true).length, type: "number" as const, hint: `${rows.filter((d) => d.eligible === false).length} not eligible · ${rows.filter((d) => d.eligible === null).length} not assessed`, tone: "teal" as const },
                { label: "With contractors", value: total.open, type: "number" as const, hint: "Sent, inspected, reopened or rectified", tone: "indigo" as const },
                { label: "Overdue", value: total.overdue, type: "number" as const, hint: "Past the fix-by date", tone: total.overdue ? ("danger" as const) : ("success" as const) },
                { label: "Fixed within target", value: total.withinTarget, type: "percent" as const, hint: `${total.rectified} rectified`, tone: "success" as const },
                { label: "Avg days to rectify", value: total.avgDaysToRectify, type: "number" as const, hint: "Sent → rectified" },
                { label: "Back-charge cost", value: total.backChargeCost, type: "money" as const, hint: `${total.backCharged} back-charged defect(s)`, tone: "warning" as const },
            ],
            bars: [
                { title: "Sent per contractor", items: perContractor.map((c) => ({ label: c.contractor, value: c.sent })) },
                { title: "By status", items: countBy(rows, (d) => DEFECT_STATUS_LABEL[d.status]) },
                { title: "By category", items: countBy(rows, (d) => (d.categoryId ? (categories.get(d.categoryId) ?? "—") : "No category")) },
                { title: "By severity", items: countBy(rows, (d) => SEVERITY_LABEL[d.severity]) },
            ],
            tables: [
                table(
                    "Contractor performance",
                    [
                        ["contractor", "Contractor"], ["sent", "Sent", "number"], ["open", "Open", "number"], ["overdue", "Overdue", "number"], ["rectified", "Rectified", "number"],
                        ["withinTarget", "Within target", "percent"], ["avgDaysToRectify", "Avg days to rectify", "number"], ["reopened", "Reopened", "number"],
                        ["backCharged", "Back-charged", "number"], ["backChargeCost", "Back-charge cost", "money"],
                    ],
                    perContractor,
                    "Defects reported in the period that were sent to each contractor",
                ),
                table(
                    "Overdue defects",
                    [["defectNumber", "Defect", "text", "href"], ["title", "Title"], ["place", "Place"], ["contractor", "Contractor"], ["targetDate", "Fix by"], ["daysLate", "Days late", "number"]],
                    overdue
                        .sort((a, b) => a.targetDate!.getTime() - b.targetDate!.getTime())
                        .map((d) => ({ href: `/defects/${d.id}`, defectNumber: d.defectNumber, title: d.title, place: place(d), contractor: d.vendor?.name ?? "—", targetDate: isoDate(d.targetDate!), daysLate: daysLate(d.targetDate!) })),
                ),
                table(
                    "Defects",
                    [
                        ["defectNumber", "Defect", "text", "href"], ["title", "Title"], ["place", "Place"], ["severity", "Severity"], ["status", "Status"], ["eligibility", "DLP"],
                        ["contractor", "Contractor"], ["reportedOn", "Reported"], ["targetDate", "Fix by"],
                    ],
                    rows.map((d) => ({
                        href: `/defects/${d.id}`,
                        defectNumber: d.defectNumber,
                        title: d.title,
                        place: place(d),
                        severity: SEVERITY_LABEL[d.severity],
                        status: DEFECT_STATUS_LABEL[d.status] + (d.backCharge ? " (back-charge)" : ""),
                        eligibility: eligibility(d),
                        contractor: d.vendor?.name ?? "—",
                        reportedOn: isoDate(d.reportedOn),
                        targetDate: d.targetDate ? isoDate(d.targetDate) : null,
                    })),
                ),
            ],
        };
    }

    // ---------- Helpers ----------

    // Actor, company, time zone, today, the timestamp range and the readable filters
    private async context(companyCode: string, userId: string, filter: ReportFilterDto): Promise<Ctx> {
        const [actor, companyId, general, today] = await Promise.all([
            this.scopes.actor(userId),
            this.companyId(companyCode),
            this.settings.getSetting(companyCode, "general"),
            this.settings.companyToday(companyCode),
        ]);
        const tz = general.timezone;
        const labels = [{ label: "Period", value: `${filter.from} to ${filter.to}` }];
        const [building, category, staff, vendor] = await Promise.all([
            filter.buildingId ? this.prisma.building.findFirst({ where: { id: filter.buildingId, companyId }, select: { name: true } }) : null,
            filter.categoryId ? this.prisma.category.findFirst({ where: { id: filter.categoryId, companyId }, select: { name: true } }) : null,
            filter.staffId ? this.prisma.staff.findFirst({ where: { id: filter.staffId, companyId }, select: { name: true } }) : null,
            filter.vendorId ? this.prisma.vendor.findFirst({ where: { id: filter.vendorId, companyId }, select: { name: true } }) : null,
        ]);
        if (building) labels.push({ label: "Building", value: building.name });
        if (category) labels.push({ label: "Category", value: category.name });
        if (staff) labels.push({ label: "Technician", value: staff.name });
        if (vendor) labels.push({ label: "Contractor", value: vendor.name });
        if (filter.status) labels.push({ label: "Status", value: filter.status });
        if (actor.scope.kind !== "all") labels.push({ label: "Data scope", value: actor.scope.kind === "assigned" ? "My buildings" : "My own work" });
        return { companyId, actor, tz, today, todayIso: isoDate(today), range: zonedDayRange(filter.from, filter.to, tz), filter, filterLabels: labels };
    }

    // Work orders created in the period, in the scope, with the bar's filters
    private workOrderWhere(ctx: Ctx): Prisma.WorkOrderWhereInput {
        const { filter } = ctx;
        return {
            AND: [
                { companyId: ctx.companyId, createdAt: ctx.range },
                workOrderScopeFilter(ctx.actor.scope),
                filter.buildingId ? { buildingId: filter.buildingId } : {},
                filter.categoryId ? { categoryId: filter.categoryId } : {},
                filter.staffId ? { assignees: { some: { id: filter.staffId } } } : {},
                filter.status ? { status: filter.status as WorkOrderStatus } : {},
            ],
        };
    }

    // A status that doesn't exist for this report → 400 (it would silently match nothing)
    private assertStatus(ctx: Ctx, allowed: string[]) {
        if (ctx.filter.status && !allowed.includes(ctx.filter.status)) throw new BadRequestException(`Unknown status "${ctx.filter.status}" for this report`);
    }

    private async categoryNames(companyId: string) {
        const rows = await this.prisma.category.findMany({ where: { companyId }, select: { id: true, name: true } });
        return new Map(rows.map((c) => [c.id, c.name]));
    }

    private async buildingNames(companyId: string) {
        const rows = await this.prisma.building.findMany({ where: { companyId }, select: { id: true, name: true } });
        return new Map(rows.map((b) => [b.id, b.name]));
    }

    private async companyId(companyCode: string) {
        const company = await this.prisma.company.findUnique({ where: { code: companyCode }, select: { id: true } });
        if (!company) throw new NotFoundException("Company not found");
        return company.id;
    }
}

// ---------- Small helpers ----------

// "YYYY-MM-DD" ↔ UTC-midnight Date (Prisma @db.Date)
const plain = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const isoDate = (d: Date) => d.toISOString().slice(0, 10);

// A PPM work order → the plain row of ppmCompliance() (completion day in the company time zone)
const toPpmRow = (w: { dueDate: Date | null; status: string; completedAt: Date | null }, tz: string) => ({
    dueDate: isoDate(w.dueDate!),
    status: w.status,
    completedOn: w.completedAt ? localDate(w.completedAt, tz) : null,
});

// The plain date of an instant in the company time zone
export const localDate = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

// A table from [key, label, type?, hrefKey?] columns; rows cut at MAX_TABLE_ROWS (totalRows = the full count)
function table(title: string, columns: [string, string, ReportTable["columns"][number]["type"]?, string?][], rows: object[], description?: string): ReportTable {
    return {
        title,
        description,
        columns: columns.map(([key, label, type, hrefKey]) => ({ key, label, ...(type ? { type } : {}), ...(hrefKey ? { hrefKey } : {}) })),
        rows: rows.slice(0, MAX_TABLE_ROWS) as Record<string, ReportCell>[],
        ...(rows.length > MAX_TABLE_ROWS ? { totalRows: rows.length } : {}),
    };
}
