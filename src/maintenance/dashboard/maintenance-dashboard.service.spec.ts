/**
 * File: src/maintenance/dashboard/maintenance-dashboard.service.spec.ts
 * Purpose: Unit tests of the Maintenance dashboard with a fake Prisma and fake services:
 *          - sections per data scope and role: technician (own) → only "my work" / "my requests", never company
 *            numbers or the PPM / parts / assets / report services; requester → only "my requests"; admin → every
 *            KPI and list; a role without work-requests.approve → no review tile / list; assigned → its buildings
 *          - same numbers as the lists: the counts use exactly workOrderListWhere() + workOrderScopeFilter (what
 *            GET /work-orders uses); PPM compliance is the report's own total; the trend buckets by company day
 *          - tenant visits (Step 35): "to book" only with work-orders.edit, "today" for viewers, own scope in "My work"
 */
import type { Actor, DataScope, DataScopeService } from "../../auth/data-scope.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import type { AppointmentsService } from "../appointments/appointments.service.js";
import type { AssetsService } from "../assets/assets.service.js";
import type { DlpPeriodsService } from "../dlp-periods/dlp-periods.service.js";
import type { PartsService } from "../parts/parts.service.js";
import type { PpmService } from "../ppm/ppm.service.js";
import type { ReportsService } from "../reports/reports.service.js";
import { workOrderListWhere, workOrderScopeFilter, type WorkOrdersService } from "../work-orders/work-orders.service.js";
import { MaintenanceDashboardService } from "./maintenance-dashboard.service.js";

type Call = { model: string; method: string; args: { where?: unknown } };

// Fake Prisma: records every query; answers with `answers[model.method]` or an empty result
function fakePrisma(answers: Record<string, unknown> = {}) {
    const calls: Call[] = [];
    const model = (name: string) =>
        new Proxy(
            {},
            {
                get: (_t, method: string) =>
                    vi.fn(async (args: Call["args"] = {}) => {
                        calls.push({ model: name, method, args });
                        const key = `${name}.${method}`;
                        if (key in answers) return answers[key];
                        if (method === "count") return 0;
                        if (method === "findUnique" && name === "company") return { id: "c1" };
                        return [];
                    }),
            },
        );
    return { prisma: new Proxy({}, { get: (_t, name: string) => model(name) }) as unknown as PrismaService, calls };
}

const today = new Date("2026-12-10T00:00:00.000Z");
const clock = { today, monthStart: new Date("2026-11-30T21:00:00.000Z") };

function setup(scope: DataScope, permissions: string[], answers: Record<string, unknown> = {}) {
    const { prisma, calls } = fakePrisma(answers);
    const actor: Actor = { userId: "u1", name: "User", staffId: "s-me", permissions, scope };
    const services = {
        // DLP periods (Step 36): one ending in 30 days, one ended but still ACTIVE, one fine
        periods: {
            findAll: vi.fn(async () => [
                { id: "p1", code: "DLP-0001", buildingName: "Pearl", vendorName: "Al Jazeera", endDate: new Date("2027-01-09T00:00:00Z"), daysLeft: 30, openDefects: 2, dlpAlert: "ending" },
                { id: "p2", code: "DLP-0002", buildingName: "Marina", vendorName: "Doha MEP", endDate: new Date("2026-12-01T00:00:00Z"), daysLeft: -9, openDefects: 0, dlpAlert: "ended" },
                { id: "p3", code: "DLP-0003", buildingName: "Lusail", vendorName: "X", endDate: new Date("2027-12-01T00:00:00Z"), daysLeft: 356, openDefects: 0, dlpAlert: null },
            ]),
        },
        ppm: { findAll: vi.fn(async () => ({ today: "2026-12-10", allowAsOf: false, plans: [] })) },
        parts: { findAll: vi.fn(async () => ({ stats: { total: 5, inactive: 0, low: 2, out: 1, stockValue: 0 }, parts: [] })) },
        assets: { findAll: vi.fn(async () => []) },
        reports: { ppmComplianceTotal: vi.fn(async () => ({ compliance: 75, onTime: 3, planned: 5, cancelled: 0, upcoming: 1 })) },
        appointments: {
            dashboardLists: vi.fn(async (_c: string, _s: DataScope, _t: number, wants: { toBook: boolean; today: boolean }) => ({
                toBook: wants.toBook ? { total: 2, rows: [] } : undefined,
                today: wants.today ? { total: 1, rows: [] } : undefined,
            })),
        },
    };
    const service = new MaintenanceDashboardService(
        prisma,
        { actor: vi.fn(async () => actor) } as unknown as DataScopeService,
        { getSetting: vi.fn(async () => ({ timezone: "Asia/Qatar" })) } as unknown as SettingsService,
        { clock: vi.fn(async () => clock) } as unknown as WorkOrdersService,
        services.ppm as unknown as PpmService,
        services.parts as unknown as PartsService,
        services.assets as unknown as AssetsService,
        services.reports as unknown as ReportsService,
        services.appointments as unknown as AppointmentsService,
        services.periods as unknown as DlpPeriodsService,
    );
    return { service, calls, services, actor };
}

const json = (v: unknown) => JSON.stringify(v);
const own: DataScope = { kind: "own", userId: "u1", staffId: "s-me" };

describe("MaintenanceDashboardService sections", () => {
    it("technician (own): only my work + my requests, never company numbers", async () => {
        const { service, calls, services } = setup(own, ["work-orders.view", "work-orders.edit", "work-requests.view", "work-requests.create", "ppm.view", "spare-parts.view", "assets.view"]);
        const result = await service.dashboard("TNT-0001", "u1");
        expect(result.view).toBe("own");
        expect(result).not.toHaveProperty("kpis");
        expect(result).toHaveProperty("myWork");
        expect(result).toHaveProperty("myRequests");
        // Every work-order query is limited to work orders assigned to my staff record
        const wo = calls.filter((c) => c.model === "workOrder");
        expect(wo.length).toBeGreaterThan(0);
        for (const c of wo) expect(json(c.args.where)).toContain('"assignees":{"some":{"id":"s-me"}}');
        // Requests = sent by me
        for (const c of calls.filter((c) => c.model === "workRequest")) expect(json(c.args.where)).toContain('"requestedById":"u1"');
        // No company-wide services
        expect(services.ppm.findAll).not.toHaveBeenCalled();
        expect(services.parts.findAll).not.toHaveBeenCalled();
        expect(services.assets.findAll).not.toHaveBeenCalled();
        expect(services.reports.ppmComplianceTotal).not.toHaveBeenCalled();
        // Today's visits on MY work orders (own scope), never the "to book" list
        expect(services.appointments.dashboardLists).toHaveBeenCalledWith("TNT-0001", own, 5, { toBook: false, today: true });
        expect(result).toMatchObject({ myWork: { visitsToday: { total: 1 } } });
    });

    it("visits: 'to book' only for those who book (work-orders.edit), 'today' for every viewer", async () => {
        const viewer = setup({ kind: "all" }, ["work-orders.view"]);
        const v = await viewer.service.dashboard("TNT-0001", "u1");
        expect(v).toMatchObject({ visits: { toBook: undefined, today: { total: 1 } } });
        const booker = setup({ kind: "all" }, ["work-orders.view", "work-orders.edit"]);
        expect(await booker.service.dashboard("TNT-0001", "u1")).toMatchObject({ visits: { toBook: { total: 2 }, today: { total: 1 } } });
        const none = setup({ kind: "all" }, ["assets.view"]);
        expect(await none.service.dashboard("TNT-0001", "u1")).toMatchObject({ visits: undefined });
        expect(none.services.appointments.dashboardLists).not.toHaveBeenCalled();
    });

    it("requester (own, no work-orders.view): only my requests, with the New request button", async () => {
        const { service, calls } = setup(own, ["work-requests.view", "work-requests.create"]);
        const result = await service.dashboard("TNT-0001", "u1");
        expect(result).toMatchObject({ view: "own", myWork: undefined, myRequests: { canCreate: true } });
        expect(calls.some((c) => c.model === "workOrder")).toBe(false);
    });

    it("admin (all, '*'): every KPI and list", async () => {
        const { service, services } = setup({ kind: "all" }, ["*"]);
        const result = await service.dashboard("TNT-0001", "u1");
        if (result.view !== "company") throw new Error("company view expected");
        expect(Object.values(result.kpis).every((v) => v !== undefined)).toBe(true);
        expect(Object.values(result.lists).every((v) => v !== undefined)).toBe(true);
        expect(result.kpis.stock).toEqual({ low: 2, out: 1 });
        expect(services.ppm.findAll).toHaveBeenCalledWith("TNT-0001", "u1", { due: "week" });
        expect(services.assets.findAll).toHaveBeenCalledWith("TNT-0001", { warranty: "soon" });
    });

    it("a role without work-requests.approve gets no review tile or list (Auditor)", async () => {
        const { service } = setup({ kind: "all" }, ["work-orders.view", "work-requests.view", "ppm.view", "assets.view", "spare-parts.view"]);
        const result = await service.dashboard("TNT-0001", "u1");
        if (result.view !== "company") throw new Error("company view expected");
        expect(result.kpis.waitingReview).toBeUndefined();
        expect(result.lists.requestsToReview).toBeUndefined();
        expect(result.kpis.overdue).toBeDefined();
    });

    it("assigned: work orders and requests of its buildings only", async () => {
        const { service, calls } = setup({ kind: "assigned", buildingIds: ["b1"] }, ["*"]);
        await service.dashboard("TNT-0001", "u1");
        for (const c of calls.filter((c) => c.model === "workOrder" || c.model === "workRequest")) expect(json(c.args.where)).toContain('"buildingId":{"in":["b1"]}');
    });
});

describe("MaintenanceDashboardService DLP section (Step 36)", () => {
    it("has no DLP section without defects.view / dlp-periods.view", async () => {
        const { service, services } = setup({ kind: "all" }, ["work-orders.view"]);
        const result = await service.dashboard("TNT-0001", "u1");
        if (result.view !== "company") throw new Error("company view expected");
        expect(result.dlp).toBeUndefined();
        expect(services.periods.findAll).not.toHaveBeenCalled();
    });

    it("counts overdue defects with the list's own filter and scope (assigned buildings)", async () => {
        const { service, calls } = setup({ kind: "assigned", buildingIds: ["b1"] }, ["defects.view"]);
        const result = await service.dashboard("TNT-0001", "u1");
        if (result.view !== "company") throw new Error("company view expected");
        expect(result.dlp?.periods).toBeUndefined(); // no dlp-periods.view
        const count = calls.find((c) => c.model === "defect" && c.method === "count");
        expect(json(count!.args.where)).toContain('"buildingId":{"in":["b1"]}');
        expect(json(count!.args.where)).toContain('"status":{"in":["SENT","INSPECTED","REOPENED"]}'); // overdue = with the contractor
        expect(json(count!.args.where)).toContain('"targetDate":{"lt":"2026-12-10T00:00:00.000Z"}');
    });

    it("groups defects with contractors by contractor (same statuses as the dashboard link)", async () => {
        const { service } = setup({ kind: "all" }, ["defects.view"], {
            "defect.groupBy": [
                { vendorId: "v1", _count: { _all: 3 } },
                { vendorId: "v2", _count: { _all: 1 } },
            ],
            "vendor.findMany": [
                { id: "v1", name: "Al Jazeera" },
                { id: "v2", name: "Doha MEP" },
            ],
        });
        const result = await service.dashboard("TNT-0001", "u1");
        if (result.view !== "company") throw new Error("company view expected");
        expect(result.dlp?.byContractor).toMatchObject({ total: 4, statuses: ["SENT", "INSPECTED", "REOPENED", "RECTIFIED"], rows: [{ vendorName: "Al Jazeera", open: 3 }, { vendorName: "Doha MEP", open: 1 }] });
    });

    it("lists DLP periods ending soon (= ?alert=ending) and counts the ended ones", async () => {
        const { service } = setup({ kind: "all" }, ["dlp-periods.view"]);
        const result = await service.dashboard("TNT-0001", "u1");
        if (result.view !== "company") throw new Error("company view expected");
        expect(result.dlp?.periods).toMatchObject({ total: 1, ended: 1, rows: [{ code: "DLP-0001", endDate: "2027-01-09", daysLeft: 30 }] });
        expect(result.dlp?.overdueDefects).toBeUndefined();
    });
});

describe("MaintenanceDashboardService numbers = the lists / reports", () => {
    it("counts overdue / due today / completed this month with the list's own where-builder", async () => {
        const { service, calls } = setup({ kind: "all" }, ["work-orders.view"]);
        await service.dashboard("TNT-0001", "u1");
        const counts = calls.filter((c) => c.model === "workOrder" && c.method === "count").map((c) => json(c.args.where));
        for (const filter of [{ overdue: "true" as const }, { due: "today" as const }, { completed: "month" as const }]) {
            const listWhere = json({ AND: [{ companyId: "c1" }, workOrderScopeFilter({ kind: "all" }), ...workOrderListWhere(filter, clock)] });
            expect(counts).toContain(listWhere);
        }
    });

    it("shows the PPM Compliance report's own total for this month", async () => {
        const { service, services } = setup({ kind: "all" }, ["ppm.view"]);
        const result = await service.dashboard("TNT-0001", "u1");
        if (result.view !== "company") throw new Error("company view expected");
        expect(services.reports.ppmComplianceTotal).toHaveBeenCalledWith("TNT-0001", "u1", "2026-12-01", "2026-12-31");
        expect(result.kpis.ppmCompliance).toMatchObject({ value: 75, onTime: 3, due: 4 });
    });

    it("buckets the trend by the company's day (Qatar: 22:00 UTC = the next day)", async () => {
        const { service } = setup({ kind: "all" }, ["work-orders.view"], {
            // One row for every work-order query (trend + overdue list)
            "workOrder.findMany": [
                { id: "w1", woNumber: "WO-000001", title: "Leak", status: "COMPLETED", priority: null, dueDate: null, building: { name: "Tower" }, createdAt: new Date("2026-12-09T22:00:00Z"), completedAt: new Date("2026-12-09T22:00:00Z") },
            ],
        });
        const result = await service.dashboard("TNT-0001", "u1");
        if (result.view !== "company" || !result.trend) throw new Error("trend expected");
        expect(result.trend.days).toHaveLength(30);
        expect(result.trend.days.at(-1)).toMatchObject({ date: "2026-12-10", created: 1, completed: 1 });
    });
});
