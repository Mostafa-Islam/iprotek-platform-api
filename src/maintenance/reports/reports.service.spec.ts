/**
 * File: src/maintenance/reports/reports.service.spec.ts
 * Purpose: Unit tests of the data scope + company filter on the reports, with a fake Prisma that records every
 *          query: scope "own" (technician) only reads work orders assigned to their staff record and sees only their
 *          own technician line; "assigned" reads only its buildings; movements without a work order are hidden from
 *          "own"; every query is limited to the company; a status that doesn't exist for the report → 400.
 */
import type { DataScope, DataScopeService } from "../../auth/data-scope.js";
import type { AuditService } from "../../audit/audit.service.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import { ReportsService } from "./reports.service.js";
import type { ReportFilterDto } from "./reports.schema.js";

type Call = { model: string; method: string; args: { where?: unknown } };

// Fake Prisma: every model method records its arguments and answers with an empty result (or `answers`)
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
                        if (method === "findFirst") return null;
                        return [];
                    }),
            },
        );
    const prisma = new Proxy({}, { get: (_t, name: string) => model(name) }) as unknown as PrismaService;
    return { prisma, calls };
}

function service(scope: DataScope, staffId: string | null = "s-me", answers: Record<string, unknown> = {}) {
    const { prisma, calls } = fakePrisma(answers);
    const scopes = { actor: vi.fn(async () => ({ userId: "u1", name: "Tech", staffId, permissions: ["reports.view"], scope })) } as unknown as DataScopeService;
    const settings = {
        getSetting: vi.fn(async () => ({ timezone: "Asia/Qatar" })),
        companyToday: vi.fn(async () => new Date("2026-12-09T00:00:00.000Z")),
    } as unknown as SettingsService;
    const audit = { log: vi.fn() } as unknown as AuditService;
    return { reports: new ReportsService(prisma, scopes, settings, audit), calls };
}

const filter: ReportFilterDto = { from: "2026-12-01", to: "2026-12-09", period: "month" };
const json = (c: Call) => JSON.stringify(c.args.where ?? {});
const own: DataScope = { kind: "own", userId: "u1", staffId: "s-me" };
const assigned: DataScope = { kind: "assigned", buildingIds: ["b1", "b2"] };

describe("ReportsService data scope", () => {
    it("work orders: 'own' reads only work orders assigned to me, always in the company", async () => {
        const { reports, calls } = service(own);
        await reports.run("TNT-0001", "u1", "work-orders", filter);
        const woCalls = calls.filter((c) => c.model === "workOrder");
        expect(woCalls.length).toBeGreaterThan(0);
        for (const c of woCalls) {
            expect(json(c)).toContain('"assignees":{"some":{"id":"s-me"}}');
            expect(json(c)).toContain('"companyId":"c1"');
        }
    });

    it("work orders: 'assigned' reads only its buildings", async () => {
        const { reports, calls } = service(assigned);
        await reports.run("TNT-0001", "u1", "work-orders", filter);
        for (const c of calls.filter((c) => c.model === "workOrder")) expect(json(c)).toContain('"buildingId":{"in":["b1","b2"]}');
    });

    it("'own' without a staff record matches nothing", async () => {
        const { reports, calls } = service({ kind: "own", userId: "u1", staffId: null }, null);
        await reports.run("TNT-0001", "u1", "work-orders", filter);
        for (const c of calls.filter((c) => c.model === "workOrder")) expect(json(c)).toContain('"id":{"in":[]}');
    });

    it("technicians: 'own' shows only my own line, not colleagues on the same work orders", async () => {
        const wo = { status: "COMPLETED", dueDate: null, createdAt: new Date("2026-12-02T08:00:00Z"), completedAt: new Date("2026-12-02T10:00:00Z"), assignees: [{ id: "s-me" }, { id: "s-other" }] };
        const { reports } = service(own, "s-me", {
            "workOrder.findMany": [wo],
            "staff.findMany": [{ id: "s-me", name: "Me", employeeId: "EMP-0001" }],
        });
        const result = await reports.run("TNT-0001", "u1", "technicians", filter);
        expect(result.tables[0].rows.map((r) => r.employeeId)).toEqual(["EMP-0001"]);
    });

    it("work requests: 'own' = requests I sent", async () => {
        const { reports, calls } = service(own);
        await reports.run("TNT-0001", "u1", "work-requests", filter);
        for (const c of calls.filter((c) => c.model === "workRequest")) expect(json(c)).toContain('"requestedById":"u1"');
    });

    it("assets: 'assigned' by building, 'own' = assets on my work orders", async () => {
        const a = service(assigned);
        await a.reports.run("TNT-0001", "u1", "assets", filter);
        for (const c of a.calls.filter((c) => c.model === "asset")) expect(json(c)).toContain('"buildingId":{"in":["b1","b2"]}');

        const o = service(own);
        await o.reports.run("TNT-0001", "u1", "assets", filter);
        for (const c of o.calls.filter((c) => c.model === "asset")) expect(json(c)).toContain('"workOrders":{"some":{"assignees":{"some":{"id":"s-me"}}}}');
    });

    it("parts: movements without a work order are hidden from 'own', shown to 'assigned'", async () => {
        const o = service(own);
        await o.reports.run("TNT-0001", "u1", "parts", filter);
        const ownMoves = o.calls.filter((c) => c.model === "partMovement");
        expect(ownMoves.length).toBeGreaterThan(0);
        for (const c of ownMoves) expect(json(c)).not.toContain('"workOrderId":null');

        const a = service(assigned);
        await a.reports.run("TNT-0001", "u1", "parts", filter);
        for (const c of a.calls.filter((c) => c.model === "partMovement")) expect(json(c)).toContain('"workOrderId":null');
    });

    it("PPM: only PPM work orders due in the period, in the scope", async () => {
        const { reports, calls } = service(own);
        await reports.run("TNT-0001", "u1", "ppm", filter);
        const c = calls.find((c) => c.model === "workOrder")!;
        expect(json(c)).toContain('"ppmPlanId":{"not":null}');
        expect(json(c)).toContain('"assignees":{"some":{"id":"s-me"}}');
    });

    it("refuses a status that doesn't exist for the report", async () => {
        const { reports } = service({ kind: "all" });
        await expect(reports.run("TNT-0001", "u1", "work-orders", { ...filter, status: "CONVERTED" })).rejects.toThrow(/Unknown status/);
        await expect(reports.run("TNT-0001", "u1", "work-requests", { ...filter, status: "CONVERTED" })).resolves.toBeTruthy();
    });
});
