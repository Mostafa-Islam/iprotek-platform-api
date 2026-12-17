/**
 * File: src/dashboard/dashboard.service.spec.ts
 * Purpose: Unit tests of the core dashboard sections per permission (fake Prisma): no audit-log.view → no recent
 *          activity (the audit list is never read); units only with units.view; people per permission; occupancy
 *          from the shared rule (occupancy.ts); every count limited to the company; resident documents only with
 *          residents.view AND resident-documents.view (the Auditor has residents.view only → no section).
 */
import type { AuditLogsService } from "../audit/audit-logs.service.js";
import type { DataScopeService } from "../auth/data-scope.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { ResidentDocumentsService } from "../residents/documents/resident-documents.service.js";
import type { RatingsService } from "../ratings/ratings.service.js";
import { DashboardService } from "./dashboard.service.js";

function setup(permissions: string[]) {
    const calls: { model: string; where: unknown }[] = [];
    // Units: 10 in all, 8 rentable, 6 occupied
    const count = (model: string) =>
        vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
            calls.push({ model, where });
            if (model === "unit") return where.occupied ? 6 : where.category ? 8 : 10;
            return 3;
        });
    const prisma = {
        company: { findUnique: vi.fn(async () => ({ id: "c1" })) },
        building: { count: count("building") },
        unit: { count: count("unit") },
        resident: { count: count("resident") },
        staff: { count: count("staff") },
    } as unknown as PrismaService;
    const auditLogs = { list: vi.fn(async () => ({ rows: [{ id: "a1" }], total: 42, page: 1, pageSize: 10 })) };
    const scopes = { actor: vi.fn(async () => ({ userId: "u1", name: "U", staffId: null, permissions, scope: { kind: "all" } })) } as unknown as DataScopeService;
    const documents = { overview: vi.fn(async () => ({ expired: 1, expiring: 2, top: [] })) };
    const ratings = { lowOpen: vi.fn(async () => ({ total: 1, rows: [] })), mine: vi.fn(async () => ({ waiting: [], rated: [] })) };
    return {
        service: new DashboardService(prisma, scopes, auditLogs as unknown as AuditLogsService, documents as unknown as ResidentDocumentsService, ratings as unknown as RatingsService),
        auditLogs,
        documents,
        calls,
    };
}

describe("DashboardService.core", () => {
    it("gives every section to Full Access, with occupancy from the shared rule", async () => {
        const { service, calls } = setup(["*"]);
        const result = await service.core("TNT-0001", "u1");
        expect(result.locations).toEqual({ buildings: 3, units: 10, occupiedUnits: 6, rentableUnits: 8, occupancyRate: 75 });
        expect(result.people).toEqual({ activeResidents: 3, activeStaff: 3 });
        expect(result.activity).toEqual({ rows: [{ id: "a1" }], total: 42 });
        for (const c of calls) expect(c.where).toMatchObject({ companyId: "c1" });
    });

    it("leaves login rows out of the recent activity", async () => {
        const { service, auditLogs } = setup(["*"]);
        await service.core("TNT-0001", "u1");
        expect(auditLogs.list).toHaveBeenCalledWith("TNT-0001", { page: 1, pageSize: 10, excludeActions: ["LOGIN"] });
    });

    it("has no recent activity without audit-log.view (the audit list is not read)", async () => {
        const { service, auditLogs } = setup(["buildings.view", "residents.view"]);
        const result = await service.core("TNT-0001", "u1");
        expect(result.activity).toBeUndefined();
        expect(auditLogs.list).not.toHaveBeenCalled();
        expect(result.locations?.units).toBeNull(); // no units.view
        expect(result.people).toEqual({ activeResidents: 3, activeStaff: null }); // no staff.view
    });

    it("gives nothing to a requester", async () => {
        const { service } = setup(["work-requests.view", "work-requests.create"]);
        expect(await service.core("TNT-0001", "u1")).toEqual({ locations: undefined, people: undefined, activity: undefined, documents: undefined, lowRatings: undefined, toRate: undefined });
    });

    it("gives resident documents only with residents.view AND resident-documents.view", async () => {
        const full = setup(["*"]);
        expect((await full.service.core("TNT-0001", "u1")).documents).toEqual({ expired: 1, expiring: 2, top: [] });

        const both = setup(["residents.view", "resident-documents.view"]);
        expect((await both.service.core("TNT-0001", "u1")).documents).toBeDefined();

        // The Auditor has residents.view but not the documents → no section, never read
        const auditor = setup(["residents.view", "audit-log.view"]);
        expect((await auditor.service.core("TNT-0001", "u1")).documents).toBeUndefined();
        expect(auditor.documents.overview).not.toHaveBeenCalled();
    });
});
