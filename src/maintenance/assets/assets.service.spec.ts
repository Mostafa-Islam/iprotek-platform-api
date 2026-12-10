/**
 * File: src/maintenance/assets/assets.service.spec.ts
 * Purpose: Unit tests of the QR label rules (Step 30) with a fake Prisma that records every query:
 *          - findByCode: always limited to the company, the code read case-insensitively, junk codes never reach
 *            the database, "assigned" outside its buildings → the same 404 as an unknown code, "own" finds it
 *          - labels: order kept, codes outside the scope skipped (count only)
 *          - costs: labor + parts of the asset's work orders (cancelled left out, work-order scope applied);
 *            { costs: null } without work-orders.view or with scope "own"
 *          - assetLabelsQuerySchema: 1–200 codes, upper-cased, duplicates removed
 */
import { NotFoundException } from "@nestjs/common";
import type { AuditService } from "../../audit/audit.service.js";
import type { DataScope, DataScopeService } from "../../auth/data-scope.js";
import type { StorageService } from "../../common/storage/storage.service.js";
import type { UnitsService } from "../../locations/units/units.service.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import { assetLabelsQuerySchema } from "./asset.schema.js";
import { AssetsService } from "./assets.service.js";

type Call = { model: string; method: string; args: { where?: unknown } };

// Fake Prisma: records every call and answers from `answers` ("asset.findFirst" → value), else null / []
function fakePrisma(answers: Record<string, unknown>) {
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
                        return method === "findFirst" ? null : [];
                    }),
            },
        );
    return { prisma: new Proxy({}, { get: (_t, name: string) => model(name) }) as unknown as PrismaService, calls };
}

// The service with a fake actor (scope + permissions); the other dependencies aren't used by these methods
function service(scope: DataScope, answers: Record<string, unknown> = {}, permissions = ["assets.view", "work-orders.view"]) {
    const { prisma, calls } = fakePrisma(answers);
    const scopes = { actor: vi.fn(async () => ({ userId: "u1", name: "User", staffId: "s-me", permissions, scope })) } as unknown as DataScopeService;
    const assets = new AssetsService(prisma, {} as UnitsService, {} as AuditService, {} as SettingsService, {} as StorageService, scopes);
    return { assets, calls };
}

const all: DataScope = { kind: "all" };
const own: DataScope = { kind: "own", userId: "u1", staffId: "s-me" };
const assigned: DataScope = { kind: "assigned", buildingIds: ["b1"] };
const json = (c: Call) => JSON.stringify(c.args.where ?? {});

describe("AssetsService.findByCode", () => {
    it("looks the code up in the user's company only, case-insensitively", async () => {
        const { assets, calls } = service(all, { "asset.findFirst": { id: "a1", buildingId: "b1" } });
        await expect(assets.findByCode("TNT-0001", "u1", " ast-00003 ")).resolves.toEqual({ id: "a1" });
        expect(json(calls[0])).toBe('{"assetCode":"AST-00003","company":{"code":"TNT-0001"}}');
    });

    it("unknown code (or another company's — not found in this company) → 404", async () => {
        const { assets } = service(all);
        await expect(assets.findByCode("TNT-0001", "u1", "AST-99999")).rejects.toBeInstanceOf(NotFoundException);
    });

    it("junk from a QR → 404 without a database query", async () => {
        const { assets, calls } = service(all);
        for (const junk of ["", "../etc", "AST", "https://evil.com", "AST-1; drop"]) {
            await expect(assets.findByCode("TNT-0001", "u1", junk)).rejects.toBeInstanceOf(NotFoundException);
        }
        expect(calls).toHaveLength(0);
    });

    it("'assigned' outside its buildings → the same 404; inside → found", async () => {
        const outside = service(assigned, { "asset.findFirst": { id: "a2", buildingId: "b2" } });
        await expect(outside.assets.findByCode("TNT-0001", "u1", "AST-00002")).rejects.toThrow("Asset not found");
        const inside = service(assigned, { "asset.findFirst": { id: "a1", buildingId: "b1" } });
        await expect(inside.assets.findByCode("TNT-0001", "u1", "AST-00001")).resolves.toEqual({ id: "a1" });
    });

    it("'own' (technician) finds any asset of the company — same rule as the asset page and files", async () => {
        const { assets } = service(own, { "asset.findFirst": { id: "a2", buildingId: "b9" } });
        await expect(assets.findByCode("TNT-0001", "u1", "AST-00002")).resolves.toEqual({ id: "a2" });
    });
});

describe("AssetsService.labels", () => {
    const row = (code: string, buildingId: string) => ({ id: code, assetCode: code, name: `Asset ${code}`, buildingId, building: { name: "Tower" }, level: null, unit: { number: "U-0301" } });

    it("keeps the order asked, skips codes outside the scope and only counts them", async () => {
        const { assets, calls } = service(assigned, { "asset.findMany": [row("AST-00001", "b1"), row("AST-00002", "b2"), row("AST-00003", "b1")] });
        const result = await assets.labels("TNT-0001", "u1", ["AST-00003", "AST-00002", "AST-00001", "AST-00404"]);
        expect(result.labels.map((l) => l.assetCode)).toEqual(["AST-00003", "AST-00001"]);
        expect(result.skipped).toBe(2);
        expect(result).not.toHaveProperty("skippedCodes");
        expect(json(calls[0])).toContain('"company":{"code":"TNT-0001"}');
    });
});

describe("AssetsService.costs", () => {
    const asset = { id: "a1", buildingId: "b1", purchaseCost: "12500.00" };
    const orders = [
        { laborCost: "200.50", parts: [{ quantity: "3", returnedQuantity: "1", unitCost: "10" }] }, // 200.50 + 20
        { laborCost: null, parts: [] },
    ];

    it("labor + parts of the asset's own work orders, cancelled left out, work-order scope applied", async () => {
        const { assets, calls } = service(assigned, { "asset.findFirst": asset, "workOrder.findMany": orders });
        await expect(assets.costs("TNT-0001", "u1", "a1")).resolves.toEqual({
            costs: { purchaseCost: 12500, laborCost: 200.5, partsCost: 20, maintenanceCost: 220.5, workOrders: 2 },
        });
        const wo = json(calls.find((c) => c.model === "workOrder")!);
        expect(wo).toContain('"status":{"not":"CANCELLED"}');
        expect(wo).toContain('"buildingId":{"in":["b1"]}');
        expect(wo).toContain('"company":{"code":"TNT-0001"}');
    });

    it("scope 'own' or no work-orders.view → { costs: null } (no work-order query)", async () => {
        const tech = service(own, { "asset.findFirst": asset });
        await expect(tech.assets.costs("TNT-0001", "u1", "a1")).resolves.toEqual({ costs: null });
        expect(tech.calls.some((c) => c.model === "workOrder")).toBe(false);
        const viewer = service(all, { "asset.findFirst": asset }, ["assets.view"]);
        await expect(viewer.assets.costs("TNT-0001", "u1", "a1")).resolves.toEqual({ costs: null });
    });

    it("asset outside the scope → 404", async () => {
        const { assets } = service(assigned, { "asset.findFirst": { ...asset, buildingId: "b2" } });
        await expect(assets.costs("TNT-0001", "u1", "a1")).rejects.toBeInstanceOf(NotFoundException);
    });
});

describe("assetLabelsQuerySchema", () => {
    it("upper-cases, trims and removes duplicates", () => {
        expect(assetLabelsQuerySchema.parse({ codes: "ast-00001, AST-00002,ast-00001," }).codes).toEqual(["AST-00001", "AST-00002"]);
    });

    it("refuses no code, a bad code and more than 200", () => {
        expect(assetLabelsQuerySchema.safeParse({ codes: "" }).success).toBe(false);
        expect(assetLabelsQuerySchema.safeParse({}).success).toBe(false);
        expect(assetLabelsQuerySchema.safeParse({ codes: "AST-1,<script>" }).success).toBe(false);
        const many = Array.from({ length: 201 }, (_, i) => `AST-${String(i + 1).padStart(5, "0")}`).join(",");
        expect(assetLabelsQuerySchema.safeParse({ codes: many }).success).toBe(false);
        expect(assetLabelsQuerySchema.safeParse({ codes: many.split(",").slice(0, 200).join(",") }).success).toBe(true);
    });
});
