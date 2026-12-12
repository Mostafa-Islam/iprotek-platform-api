/**
 * File: src/history/history.service.spec.ts
 * Purpose: Unit tests of the history service and the core sources, with fakes: a unit / building of another company
 *          → 404; more than 5 years → 400; a module source runs only when the company has the module (module off →
 *          core events only); residents only with residents.view; record changes only with audit-log.view; export
 *          needs reports.export and writes ONE EXPORT row on the place.
 */
import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Actor, DataScopeService } from "../auth/data-scope.js";
import type { AuditService } from "../audit/audit.service.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { SettingsService } from "../settings/settings.service.js";
import type { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { HistoryRegistry } from "./history-registry.js";
import type { HistoryFilterDto } from "./history.schema.js";
import { HistoryService } from "./history.service.js";
import type { HistoryContext, HistorySource } from "./history.types.js";
import { ChangesHistorySource } from "./sources/changes.source.js";
import { ResidentsHistorySource } from "./sources/residents.source.js";

const UNIT = { id: "unit-1", number: "U-0301", companyId: "c1", buildingId: "b1", level: { name: "Level 03" }, building: { name: "Pearl" } };
const STAY = { id: "st1", residentName: "Mona", type: "owner", unitId: "unit-1", movedInOn: new Date("2026-03-01T00:00:00.000Z"), movedOutOn: null, unit: { number: "U-0301", level: { code: "03" } } };
const AUDIT_ROW = { id: "l1", action: "UPDATE", entityType: "unit", entityId: "unit-1", entityCode: "U-0301", summary: "Edited unit U-0301", actorName: "Admin", actorType: "ADMIN", createdAt: new Date("2026-05-01T08:00:00.000Z") };

// Fake Prisma: the unit exists only for company "TNT-0001"; stays / audit rows answer one row each
function fakePrisma() {
    return {
        unit: {
            findFirst: vi.fn(async ({ where }: { where: { company: { code: string } } }) => (where.company.code === "TNT-0001" ? UNIT : null)),
            findMany: vi.fn(async () => []),
        },
        building: { findFirst: vi.fn(async () => null) },
        level: { findMany: vi.fn(async () => []) },
        residentStay: { count: vi.fn(async () => 1), findMany: vi.fn(async ({ where }: { where: object }) => ("movedInOn" in where ? [STAY] : [])) },
        auditLog: { findMany: vi.fn(async () => [AUDIT_ROW]) },
    } as unknown as PrismaService;
}

// A module source that records whether it ran
const moduleSource = (): HistorySource & { ran: boolean } => {
    const s = {
        key: "maintenance",
        module: "maintenance",
        types: ["work-order"] as const,
        ran: false,
        async collect(_ctx: HistoryContext) {
            s.ran = true;
            return { events: [{ id: "wo:1:created", type: "work-order" as const, kind: "created", at: "2026-06-01T00:00:00.000Z", title: "AC" }], summary: { workOrders: 1 } };
        },
    };
    return s;
};

function setup(permissions: string[], modules: string[] = ["locations", "users", "maintenance"]) {
    const prisma = fakePrisma();
    const registry = new HistoryRegistry();
    new ResidentsHistorySource(prisma, registry).onModuleInit();
    new ChangesHistorySource(prisma, registry).onModuleInit();
    const mod = moduleSource();
    registry.register(mod);
    const actor: Actor = { userId: "u1", name: "Admin", staffId: null, permissions, scope: { kind: "all" } };
    const scopes = { actor: vi.fn(async () => actor) } as unknown as DataScopeService;
    const settings = { getSetting: vi.fn(async () => ({ timezone: "Asia/Qatar" })), companyToday: vi.fn(async () => new Date("2026-12-10T00:00:00.000Z")) } as unknown as SettingsService;
    const subscriptions = { allActive: vi.fn(async () => modules) } as unknown as SubscriptionsService;
    const audit = { log: vi.fn() } as unknown as AuditService & { log: ReturnType<typeof vi.fn> };
    const service = new HistoryService(prisma, registry, scopes, settings, subscriptions, audit);
    return { service, mod, audit };
}

// A filter as the validation pipe gives it (no types / status = everything)
const f = (over: Partial<HistoryFilterDto> = {}): HistoryFilterDto => ({ types: undefined, status: undefined, ...over });

const ALL = ["units.view", "residents.view", "audit-log.view", "reports.export"];

describe("HistoryService", () => {
    it("merges the core and module events, newest first, with the default period", async () => {
        const { service, mod } = setup(ALL);
        const h = await service.unit("TNT-0001", "u1", "unit-1", f());
        expect(mod.ran).toBe(true);
        expect(h.filters).toMatchObject({ from: "2025-12-11", to: "2026-12-10" });
        expect(h.events.map((e) => e.type)).toEqual(["work-order", "change", "resident"]);
        expect(h.summary).toMatchObject({ workOrders: 1, movedIn: 1, movedOut: 1 });
        expect(h.truncated).toBe(false);
    });

    it("another company's unit → 404", async () => {
        const { service } = setup(ALL);
        await expect(service.unit("TNT-0002", "u1", "unit-1", f())).rejects.toThrow(NotFoundException);
    });

    it("more than 5 years → 400", async () => {
        const { service } = setup(ALL);
        await expect(service.unit("TNT-0001", "u1", "unit-1", f({ from: "2020-01-01", to: "2026-12-10" }))).rejects.toThrow(BadRequestException);
    });

    it("module off → only core events, no work-order cards", async () => {
        const { service, mod } = setup(ALL, ["locations", "users"]);
        const h = await service.unit("TNT-0001", "u1", "unit-1", f());
        expect(mod.ran).toBe(false);
        expect(h.events.every((e) => e.type === "resident" || e.type === "change")).toBe(true);
        expect(h.summary.workOrders).toBeNull();
    });

    it("no residents without residents.view, no record changes without audit-log.view", async () => {
        const { service } = setup(["units.view"]);
        const h = await service.unit("TNT-0001", "u1", "unit-1", f());
        expect(h.events.map((e) => e.type)).toEqual(["work-order"]);
        expect(h.summary.movedIn).toBeNull();
    });

    it("a status filter leaves out residents and record changes", async () => {
        const { service } = setup(ALL);
        const h = await service.unit("TNT-0001", "u1", "unit-1", f({ status: ["OPEN"] }));
        expect(h.events.some((e) => e.type === "resident" || e.type === "change")).toBe(false);
        expect(h.summary.movedIn).toBe(1); // the cards ignore the filters
    });

    it("export needs reports.export and writes one EXPORT row on the place", async () => {
        const denied = setup(["units.view"]);
        await expect(denied.service.export("TNT-0001", "u1", "unit", "unit-1", f())).rejects.toThrow(ForbiddenException);

        const { service, audit } = setup(ALL);
        const file = await service.export("TNT-0001", "u1", "unit", "unit-1", f());
        expect(file.buffer.length).toBeGreaterThan(0);
        expect(file.fileName).toBe("history-U-0301-2025-12-11-2026-12-10.xlsx");
        expect(audit.log).toHaveBeenCalledTimes(1);
        expect(audit.log.mock.calls[0][1]).toMatchObject({ action: "EXPORT", entityType: "history", entityCode: "U-0301", places: [{ buildingId: "b1", unitId: "unit-1" }] });
    });
});
