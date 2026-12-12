/**
 * File: src/audit/audit.service.spec.ts
 * Purpose: Unit tests of AuditService.log() with a fake Prisma: actor type per token kind (company admin / staff /
 *          resident, support visit with its session, platform), one user lookup per request (cache), explicit
 *          System actor without a request, company from the token, and the redact list applied to every row.
 */
import type { AuthRequest, JwtPayload } from "../auth/auth.types.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import { auditContext } from "./audit-context.js";
import { MASK } from "./audit-redact.js";
import { AuditService, placeColumns } from "./audit.service.js";
import { SYSTEM_ACTOR } from "./audit.types.js";

type Row = Record<string, unknown>;

// Fake Prisma: records the created rows and answers the user lookup
function fakePrisma(account: { name: string; staff?: object | null; resident?: object | null }) {
    const rows: Row[] = [];
    const findUnique = vi.fn().mockResolvedValue({ name: account.name, staff: account.staff ?? null, resident: account.resident ?? null });
    const prisma = {
        user: { findUnique },
        auditLog: { create: vi.fn(async ({ data }: { data: Row }) => rows.push(data)) },
    };
    return { prisma: prisma as unknown as PrismaService, rows, findUnique };
}

// Runs "work" as if inside a request of this token (what the middleware does)
function inRequest<T>(user: JwtPayload, work: () => Promise<T>, ip = "10.0.0.5") {
    const request = { user, headers: {}, socket: {} } as unknown as AuthRequest;
    return auditContext.run({ request, ip }, work);
}

const company: JwtPayload = { sub: "u1", email: "a@ims.qa", companyId: "c1", companyCode: "TNT-0001", kind: "company" };
const entry = { action: "UPDATE" as const, entityType: "building", entityId: "b1", entityCode: "PRL", summary: "Edited building" };

describe("AuditService.log", () => {
    it("logs a company admin with the token's company and the request IP", async () => {
        const { prisma, rows } = fakePrisma({ name: "Sara" });
        await inRequest(company, () => new AuditService(prisma).log(prisma, entry));
        expect(rows[0]).toMatchObject({ companyId: "c1", actorType: "ADMIN", actorId: "u1", actorName: "Sara", ip: "10.0.0.5", supportSessionId: null });
    });

    it("recognises staff and resident logins", async () => {
        const staff = fakePrisma({ name: "Tech", staff: { id: "s1" } });
        await inRequest(company, () => new AuditService(staff.prisma).log(staff.prisma, entry));
        expect(staff.rows[0].actorType).toBe("STAFF");

        const resident = fakePrisma({ name: "Resident", resident: { id: "r1" } });
        await inRequest(company, () => new AuditService(resident.prisma).log(resident.prisma, entry));
        expect(resident.rows[0].actorType).toBe("RESIDENT");
    });

    it("saves a support visit as SUPPORT with its session, shown as iProtek support", async () => {
        const { prisma, rows } = fakePrisma({ name: "Omar" });
        const support: JwtPayload = { ...company, sub: "p1", kind: "support", sessionId: "sess-1", mode: "FULL" };
        await inRequest(support, () => new AuditService(prisma).log(prisma, entry));
        expect(rows[0]).toMatchObject({ actorType: "SUPPORT", actorName: "Omar (iProtek support)", supportSessionId: "sess-1", companyId: "c1" });
    });

    it("saves a platform user as PLATFORM (company passed explicitly)", async () => {
        const { prisma, rows } = fakePrisma({ name: "Owner" });
        const platform: JwtPayload = { sub: "p1", email: "platform@iprotek.qa", companyId: null, companyCode: null, kind: "platform" };
        const service = new AuditService(prisma);
        await expect(inRequest(platform, () => service.log(prisma, entry))).rejects.toThrow(/no company/);
        await inRequest(platform, () => service.log(prisma, { ...entry, companyId: "c9" }));
        expect(rows[0]).toMatchObject({ actorType: "PLATFORM", actorName: "Owner (iProtek)", companyId: "c9" });
    });

    it("reads the user once per request (cache in the request context)", async () => {
        const { prisma, rows, findUnique } = fakePrisma({ name: "Sara" });
        const service = new AuditService(prisma);
        await inRequest(company, async () => {
            await service.log(prisma, entry);
            await service.log(prisma, entry);
            await service.logMany(prisma, [entry, entry]);
        });
        expect(rows).toHaveLength(4);
        expect(findUnique).toHaveBeenCalledTimes(1);
    });

    it("needs an explicit actor outside a request (scheduler) and stores System without an IP", async () => {
        const { prisma, rows } = fakePrisma({ name: "x" });
        const service = new AuditService(prisma);
        await expect(service.log(prisma, { ...entry, companyId: "c1" })).rejects.toThrow(/explicit actor/);
        await service.log(prisma, { ...entry, companyId: "c1", actor: SYSTEM_ACTOR });
        expect(rows[0]).toMatchObject({ actorType: "SYSTEM", actorId: null, actorName: "System", ip: null });
    });

    it("applies the redact list to every row (no secrets, ID numbers masked)", async () => {
        const { prisma, rows } = fakePrisma({ name: "Sara" });
        await inRequest(company, () =>
            new AuditService(prisma).log(prisma, {
                ...entry,
                changes: {
                    name: { from: "A", to: "B" },
                    passwordHash: { from: "$2a$old", to: "$2a$new" },
                    activationTokenHash: { from: null, to: "abc" },
                    idNumber: { from: "28400000001", to: "28400000002" },
                },
            }),
        );
        expect(rows[0].changes).toEqual({ name: { from: "A", to: "B" }, idNumber: { from: MASK, to: MASK } });
        expect(JSON.stringify(rows[0])).not.toMatch(/\$2a\$|abc|2840000000/);
    });

    it("stores no changes column when nothing is left after redaction", async () => {
        const { prisma, rows } = fakePrisma({ name: "Sara" });
        await inRequest(company, () => new AuditService(prisma).log(prisma, { ...entry, changes: { password: { from: "a", to: "b" } } }));
        expect(rows[0]).not.toHaveProperty("changes");
    });
});

// Places of an entry → the two place columns (Step 31: the unit / building history reads them)
describe("placeColumns", () => {
    it("keeps each building / unit once and drops empty ones (a move = both places)", () => {
        expect(placeColumns([{ buildingId: "b1", levelId: "l1", unitId: "u1" }, { buildingId: "b1", unitId: "u2" }, { buildingId: "b2", unitId: null }])).toEqual({
            buildingIds: ["b1", "b2"],
            unitIds: ["u1", "u2"],
        });
    });

    it("is empty without places", () => {
        expect(placeColumns(undefined)).toEqual({ buildingIds: [], unitIds: [] });
    });
});
