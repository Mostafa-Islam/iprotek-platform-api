/**
 * File: src/maintenance/history/maintenance-history.source.spec.ts
 * Purpose: Data scope + permissions of the Maintenance history source, with a fake Prisma that records every query:
 *          a technician ("own") reads only work orders assigned to their staff record and sees no cost; a requester
 *          reads only their own requests; "assigned" outside its buildings sees no assets; no work-orders.view → no
 *          work-order / parts query; every query is limited to the company and the place; the status filter only
 *          keeps sources that have statuses.
 */
import type { Actor, DataScope } from "../../auth/data-scope.js";
import type { HistoryRegistry } from "../../history/history-registry.js";
import type { HistoryContext } from "../../history/history.types.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import { MaintenanceHistorySource } from "./maintenance-history.source.js";

type Call = { model: string; method: string; args: { where?: unknown } };

// Fake Prisma: every model method records its arguments and answers with an empty result
function fakePrisma() {
    const calls: Call[] = [];
    const model = (name: string) =>
        new Proxy({}, {
            get: (_t, method: string) =>
                vi.fn(async (args: Call["args"] = {}) => {
                    calls.push({ model: name, method, args });
                    if (method === "count") return 3;
                    if (method === "findFirst") return null;
                    return [];
                }),
        });
    return { prisma: new Proxy({}, { get: (_t, name: string) => model(name) }) as unknown as PrismaService, calls };
}

const ALL_VIEWS = ["work-orders.view", "work-requests.view", "assets.view"];

function run(scope: DataScope, permissions = ALL_VIEWS, over: Partial<HistoryContext> = {}) {
    const { prisma, calls } = fakePrisma();
    const source = new MaintenanceHistorySource(prisma, { register: vi.fn() } as unknown as HistoryRegistry);
    const actor: Actor = { userId: "u1", name: "User", staffId: "s-me", permissions, scope };
    const ctx: HistoryContext = {
        place: { kind: "unit", companyId: "c1", buildingId: "b1", unitId: "unit-1", code: "U-0301", name: "U-0301" },
        actor,
        tz: "Asia/Qatar",
        from: "2026-01-01",
        to: "2026-12-10",
        range: { gte: new Date("2025-12-31T21:00:00.000Z"), lt: new Date("2026-12-10T21:00:00.000Z") },
        types: null,
        status: null,
        limit: 1000,
        ...over,
    };
    return { result: source.collect(ctx), calls };
}

const json = (c: Call) => JSON.stringify(c.args.where ?? {});
const own: DataScope = { kind: "own", userId: "u1", staffId: "s-me" };

describe("MaintenanceHistorySource scope", () => {
    // Step 36: DLP defects only with defects.view, inside the defect scope ("own" = recorded / reported by me)
    it("reads defects only with defects.view, with the defect scope", async () => {
        const without = run({ kind: "all" });
        await without.result;
        expect(without.calls.some((c) => c.model === "defect")).toBe(false);

        const mine = run(own, [...ALL_VIEWS, "defects.view"]);
        await mine.result;
        const call = mine.calls.find((c) => c.model === "defect" && c.method === "findMany");
        expect(call).toBeDefined();
        expect(json(call!)).toContain('"unitId":"unit-1"');
        expect(json(call!)).toContain('"reportedById":"u1"');
        expect(json(call!)).toContain('"reporterStaffId":"s-me"');
    });

    it("every query is limited to the company and the place", async () => {
        const { result, calls } = run({ kind: "all" });
        await result;
        expect(calls.length).toBeGreaterThan(0);
        for (const c of calls) {
            expect(json(c)).toContain('"companyId":"c1"');
            expect(json(c)).toMatch(/"unitId":"unit-1"|"unitIds":\{"has":"unit-1"\}/);
        }
    });

    it("a technician ('own') reads only work orders assigned to them and sees no cost", async () => {
        const { result, calls } = run(own);
        const { summary } = await result;
        const woCalls = calls.filter((c) => c.model === "workOrder");
        expect(woCalls.length).toBeGreaterThan(0);
        for (const c of woCalls) expect(json(c)).toContain('"assignees":{"some":{"id":"s-me"}}');
        for (const c of calls.filter((c) => c.model === "partMovement")) expect(json(c)).toContain('"assignees":{"some":{"id":"s-me"}}');
        expect(summary?.maintenanceCost).toBeNull();
        expect(summary?.workOrders).toBe(3);
    });

    it("a requester ('own') reads only the requests they sent", async () => {
        const { result, calls } = run(own, ["work-requests.view"]);
        await result;
        const wr = calls.filter((c) => c.model === "workRequest");
        expect(wr).toHaveLength(1);
        expect(json(wr[0])).toContain('"requestedById":"u1"');
        expect(calls.some((c) => c.model === "workOrder" || c.model === "partMovement" || c.model === "asset")).toBe(false);
    });

    it("'assigned' outside its buildings sees no assets; inside it does", async () => {
        const outside = run({ kind: "assigned", buildingIds: ["b9"] });
        await outside.result;
        expect(outside.calls.some((c) => c.model === "asset")).toBe(false);
        const inside = run({ kind: "assigned", buildingIds: ["b1"] });
        await inside.result;
        expect(inside.calls.some((c) => c.model === "asset")).toBe(true);
        for (const c of inside.calls.filter((c) => c.model === "workOrder")) expect(json(c)).toContain('"buildingId":{"in":["b1"]}');
    });

    it("computes the cost for scope all", async () => {
        const { result } = run({ kind: "all" });
        expect((await result).summary?.maintenanceCost).toBe(0);
    });

    it("a status filter keeps work orders (only their statuses) and drops assets / parts", async () => {
        const { result, calls } = run({ kind: "all" }, ALL_VIEWS, { status: ["OPEN", "SUBMITTED"] });
        await result;
        const list = calls.find((c) => c.model === "workOrder" && c.method === "findMany" && json(c).includes('"status":{"in":["OPEN"]}'));
        expect(list).toBeDefined();
        expect(calls.some((c) => c.model === "workRequest" && json(c).includes('"status":{"in":["SUBMITTED"]}'))).toBe(true);
        expect(calls.some((c) => c.model === "asset" || c.model === "partMovement")).toBe(false);
    });

    it("the PPM type alone reads only plan-made work orders, and still fills the summary", async () => {
        const { result, calls } = run({ kind: "all" }, ALL_VIEWS, { types: ["ppm"] });
        const { summary } = await result;
        expect(calls.some((c) => c.model === "workOrder" && c.method === "findMany" && json(c).includes('"ppmPlanId":{"not":null}'))).toBe(true);
        expect(calls.some((c) => c.model === "workRequest")).toBe(false);
        expect(summary?.openWorkOrders).toBe(3);
    });
});
