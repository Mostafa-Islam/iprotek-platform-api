/**
 * File: test/audit.e2e-spec.ts
 * Purpose: End-to-end tests of the audit log (core) against the SEEDED dev database (run `npx prisma db seed` first;
 *          Docker + .env needed). Uses its own staff members ("E2E Audit …"), removed at the end with their audit rows.
 *          Covers: a create + an edit write CREATE / UPDATE rows with only the changed fields (ID number masked, no
 *          secret anywhere), the entity history route, list filters (search, action, dates), a successful login is
 *          logged and a failed one is not, a FULL support visit is logged as SUPPORT with its session (+ enter / exit
 *          rows), a refused write leaves no row, the Excel export writes an EXPORT row, a technician without
 *          audit-log.view gets 403, and another company (TNT-0002) never sees IMS rows.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";

describe("Audit log (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let tech: string;
    let demo: string;
    let owner: string;
    let imsId: string;
    const startedAt = new Date();
    const created: string[] = []; // staff ids made by this test
    const visits: string[] = []; // support visits opened by this test
    const exportRows: string[] = []; // EXPORT audit rows written by this test
    const today = new Date().toISOString().slice(0, 10);

    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const api = () => request(app.getHttpServer());

    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // A staff member body (Qatar rules: +974 = 8 digits, QID = 11 digits)
    const staffBody = (name: string, idNumber = "28463400111") => ({
        name,
        jobTitle: "Technician",
        department: "Maintenance",
        phone: "+974 55112233",
        email: null,
        idType: "QID",
        idNumber,
        skills: ["HVAC"],
        buildingIds: [],
    });

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        admin = await login("admin@ims.qa", "Admin@123");
        tech = await login("rajesh.kumar@ims.qa", "Tech@1234");
        demo = await login("admin@demo.qa", "Admin@123");
        owner = await login("platform@iprotek.qa", "Platform@123");
        imsId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
    });

    afterAll(async () => {
        // ONLY what this test made (never by time or name — other e2e files use the same database): its staff and their
        // audit rows, its support visits and their rows, its EXPORT row
        await prisma.auditLog.deleteMany({ where: { entityId: { in: created } } });
        await prisma.staff.deleteMany({ where: { id: { in: created } } });
        await prisma.auditLog.deleteMany({ where: { entityId: { in: visits } } });
        await prisma.supportSession.deleteMany({ where: { id: { in: visits } } });
        await prisma.auditLog.deleteMany({ where: { id: { in: exportRows } } });
        await app.close();
    });

    it("logs a create and an edit with only the changed fields (ID number masked)", async () => {
        const res = await api().post("/staff").set(as(admin)).send(staffBody("E2E Audit One")).expect(201);
        const id = res.body.id as string;
        created.push(id);

        await api().patch(`/staff/${id}`).set(as(admin)).send({ ...staffBody("E2E Audit One Renamed", "28463400999") }).expect(200);

        const history = await api().get(`/audit-logs/entity/staff/${id}`).set(as(admin)).expect(200);
        expect(history.body.map((r: { action: string }) => r.action)).toEqual(["UPDATE", "CREATE"]); // newest first
        const [update, create] = history.body;
        expect(create).toMatchObject({ actorType: "ADMIN", entityCode: res.body.employeeId, entityType: "staff" });
        expect(update.changes).toEqual({
            name: { from: "E2E Audit One", to: "E2E Audit One Renamed" },
            idNumber: { from: "•••", to: "•••" },
        });
        // The real ID number is nowhere in the stored row
        const stored = await prisma.auditLog.findMany({ where: { entityId: id } });
        expect(JSON.stringify(stored)).not.toMatch(/28463400/);
    });

    it("lists with filters: search by code, action and dates", async () => {
        const id = created[0];
        const code = (await prisma.staff.findUniqueOrThrow({ where: { id }, select: { employeeId: true } })).employeeId;

        const byCode = await api().get("/audit-logs").query({ q: code, entityType: "staff" }).set(as(admin)).expect(200);
        expect(byCode.body.total).toBeGreaterThanOrEqual(2);
        expect(byCode.body.rows.every((r: { entityCode: string }) => r.entityCode === code)).toBe(true);

        const updates = await api().get("/audit-logs").query({ q: code, action: "UPDATE" }).set(as(admin)).expect(200);
        expect(updates.body.rows).toHaveLength(1);

        const future = await api().get("/audit-logs").query({ q: code, from: "2099-01-01" }).set(as(admin)).expect(200);
        expect(future.body.total).toBe(0);

        await api().get("/audit-logs").query({ from: "2026-12-09", to: "2026-12-01" }).set(as(admin)).expect(400);

        const filters = await api().get("/audit-logs/filters").set(as(admin)).expect(200);
        expect(filters.body.entityTypes).toContain("staff");
    });

    it("logs a successful login, never a failed one", async () => {
        const before = new Date();
        await login("admin@ims.qa", "Admin@123");
        await api().post("/auth/login").send({ email: "admin@ims.qa", password: "Wrong-password-1" }).expect(401);
        const rows = await prisma.auditLog.findMany({ where: { companyId: imsId, action: "LOGIN", entityCode: "admin@ims.qa", createdAt: { gte: before } } });
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toMatch(/Wrong-password|Admin@123/);

        // excludeActions=LOGIN (dashboard recent activity) leaves logins out; an unknown action → 400
        const noLogins = await api().get("/audit-logs").query({ excludeActions: "LOGIN", pageSize: 100 }).set(as(admin)).expect(200);
        expect(noLogins.body.rows.some((r: { action: string }) => r.action === "LOGIN")).toBe(false);
        await api().get("/audit-logs").query({ excludeActions: "LOGIN,FOO" }).set(as(admin)).expect(400);
    });

    it("saves a support visit's changes as SUPPORT with the visit, plus enter / exit rows", async () => {
        const visit = await api().post(`/platform/companies/${imsId}/support-sessions`).set(as(owner)).send({ reason: "Ticket 9001: audit e2e test" }).expect(201);
        visits.push(visit.body.sessionId);
        const token = visit.body.token as string;
        const res = await api().post("/staff").set(as(token)).send(staffBody("E2E Audit Support")).expect(201);
        created.push(res.body.id);
        await api().post(`/platform/support-sessions/${visit.body.sessionId}/end`).set(as(owner)).expect(200);

        const row = await prisma.auditLog.findFirstOrThrow({ where: { entityId: res.body.id, action: "CREATE" } });
        expect(row).toMatchObject({ actorType: "SUPPORT", supportSessionId: visit.body.sessionId, companyId: imsId });
        expect(row.actorName).toMatch(/\(iProtek support\)$/);

        const visitRows = await prisma.auditLog.findMany({ where: { entityId: visit.body.sessionId, action: "SUPPORT_VISIT" } });
        expect(visitRows).toHaveLength(2); // entered + left
    });

    it("a refused write leaves no audit row", async () => {
        // 400 from the schema (Qatar numbers have 8 digits) → nothing saved, no audit row
        await api().post("/staff").set(as(admin)).send({ ...staffBody("E2E Audit Bad"), phone: "+974 1234" }).expect(400);
        expect(await prisma.auditLog.count({ where: { companyId: imsId, summary: { contains: "E2E Audit Bad" } } })).toBe(0);
    });

    it("exports Excel and logs the export", async () => {
        const res = await api().get("/audit-logs/export").query({ from: today, to: today }).set(as(admin)).expect(200);
        expect(res.headers["content-type"]).toContain("spreadsheetml");
        const row = await prisma.auditLog.findFirst({ where: { companyId: imsId, action: "EXPORT", entityType: "audit-log", createdAt: { gte: startedAt } }, orderBy: { createdAt: "desc" } });
        if (row) exportRows.push(row.id);
        expect(row?.summary).toMatch(/^Exported \d+ audit log row/);
    });

    it("needs audit-log.view, and each company sees only its own rows", async () => {
        await api().get("/audit-logs").set(as(tech)).expect(403);
        await api().get(`/audit-logs/entity/staff/${created[0]}`).set(as(tech)).expect(403);
        await api().get("/audit-logs").set(as(owner)).expect(403); // platform token: open a company first

        const other = await api().get("/audit-logs").query({ q: "E2E Audit" }).set(as(demo)).expect(200);
        expect(other.body.total).toBe(0);
        const history = await api().get(`/audit-logs/entity/staff/${created[0]}`).set(as(demo)).expect(200);
        expect(history.body).toEqual([]);
    });
});
