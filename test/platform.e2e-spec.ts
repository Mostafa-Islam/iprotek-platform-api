/**
 * File: test/platform.e2e-spec.ts
 * Purpose: End-to-end tests of the Super Admin portal against the SEEDED dev database (run `npx prisma db seed`
 *          first; Docker + .env needed). Never changes IMS's modules or status (other e2e files run at the same
 *          time): module / suspend cases use a company this test creates ("E2E Platform Co"), removed at the end.
 *          Covers: portals apart (company user → /platform 403, platform token → company route 403), platform roles
 *          (Support can't create), create company → 5 default roles + first admin PENDING Full Access with a working
 *          activation link, module on → 200 / off → 403 with the subscription message / expired → 403 / on again →
 *          200 with the role permissions unchanged, /auth/me modules, suspended company → login 403 + old token 401,
 *          support visit (read-only: GET ok, POST 403, every request logged; exit → token 401; FULL needs a reason),
 *          and isolation: IMS never sees TNT-0002's buildings.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";

describe("Super Admin portal (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let imsAdmin: string; // tokens
    let owner: string;
    let support: string;
    let imsId: string;
    const companies: string[] = []; // companies created by this test
    const visits: string[] = []; // support visits of IMS opened by this test
    const E2E_NAME = "E2E Platform Co";
    const E2E_ADMIN = "e2e-platform-admin@example.com";

    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const api = () => request(app.getHttpServer());

    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // Waits for the support log (written when each answer has been sent)
    async function waitForActions(sessionId: string, atLeast: number) {
        for (let i = 0; i < 20; i++) {
            const count = await prisma.supportAction.count({ where: { sessionId } });
            if (count >= atLeast) return count;
            await new Promise((r) => setTimeout(r, 100));
        }
        return prisma.supportAction.count({ where: { sessionId } });
    }

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        imsAdmin = await login("admin@ims.qa", "Admin@123");
        owner = await login("platform@iprotek.qa", "Platform@123");
        support = await login("support@iprotek.qa", "Support@123");
        imsId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
    });

    afterAll(async () => {
        // ONLY what this test made (never by name or time — other e2e files use the same database):
        // its company (cascade: roles, users, settings, modules, visits) and its visits of IMS (+ their audit rows)
        await prisma.company.deleteMany({ where: { id: { in: companies } } });
        await prisma.auditLog.deleteMany({ where: { entityId: { in: visits } } });
        await prisma.supportSession.deleteMany({ where: { id: { in: visits } } });
        await app.close();
    });

    it("keeps the portals apart", async () => {
        // Company user → Super Admin routes 403
        await api().get("/platform/companies").set(as(imsAdmin)).expect(403);
        // Platform token → company routes 403 until a company is entered
        const res = await api().get("/buildings").set(as(owner)).expect(403);
        expect(res.body.message).toBe("Open a company from the Super Admin portal first");
        // /auth/me works in both portals
        const me = await api().get("/auth/me").set(as(owner)).expect(200);
        expect(me.body).toMatchObject({ kind: "platform", company: null, platform: { role: "OWNER" } });
        const imsMe = await api().get("/auth/me").set(as(imsAdmin)).expect(200);
        expect(imsMe.body.kind).toBe("company");
        expect(imsMe.body.company.modules).toEqual(expect.arrayContaining(["locations", "users", "settings", "reports", "audit", "maintenance"]));
    });

    it("Platform Support can look but not create", async () => {
        const list = await api().get("/platform/companies").set(as(support)).expect(200);
        expect(list.body.map((c: { code: string }) => c.code)).toEqual(expect.arrayContaining(["TNT-0001", "TNT-0002"]));
        await api().post("/platform/companies").set(as(support)).send({}).expect(403);
    });

    it("creates a company with default roles, a working first-admin link and modules; module off / expired → 403", async () => {
        // ---------- Create ----------
        const created = await api()
            .post("/platform/companies")
            .set(as(owner))
            .send({ name: E2E_NAME, phone: "+974 44001234", timeZone: "Asia/Qatar", admin: { name: "E2E Admin", email: E2E_ADMIN }, modules: ["maintenance"] })
            .expect(201);
        expect(created.body.code).toMatch(/^TNT-\d{4}$/);
        const companyId = created.body.id as string;
        companies.push(companyId);

        const roles = await prisma.role.findMany({ where: { companyId }, select: { name: true } });
        expect(roles).toHaveLength(5);
        const admin = await prisma.user.findUniqueOrThrow({ where: { email: E2E_ADMIN }, select: { status: true, role: { select: { name: true, permissions: true } } } });
        expect(admin.status).toBe("PENDING");
        expect(admin.role?.permissions).toEqual(["*"]); // Full Access

        // The link works: set a password, then log in
        await api().post("/auth/activate").send({ token: created.body.activationToken, password: "E2eAdmin123" }).expect(200);
        const e2eAdmin = await login(E2E_ADMIN, "E2eAdmin123");

        // Bad phone (Qatar rules) → 400; duplicate admin email → 409
        await api().post("/platform/companies").set(as(owner)).send({ name: "E2E Bad", phone: "+974 1234", admin: { name: "X Y", email: "e2e-x@example.com" }, modules: [] }).expect(400);
        await api().post("/platform/companies").set(as(owner)).send({ name: "E2E Dup", admin: { name: "X Y", email: "admin@ims.qa" }, modules: [] }).expect(409);

        // ---------- Modules ----------
        await api().get("/assets").set(as(e2eAdmin)).expect(200);

        // Off → 403 with the subscription message, hidden from /auth/me
        await api().put(`/platform/companies/${companyId}/modules/maintenance`).set(as(owner)).send({ enabled: false }).expect(200);
        const off = await api().get("/assets").set(as(e2eAdmin)).expect(403);
        expect(off.body.message).toBe("Your company's subscription doesn't include Asset & Maintenance");
        await api().get("/settings/work-orders").set(as(e2eAdmin)).expect(403); // a module's settings key too
        await api().get("/settings/general").set(as(e2eAdmin)).expect(200); // core key
        const me = await api().get("/auth/me").set(as(e2eAdmin)).expect(200);
        expect(me.body.company.modules).not.toContain("maintenance");
        const imports = await api().get("/import/entities").set(as(e2eAdmin)).expect(200);
        expect(imports.body.map((e: { key: string }) => e.key)).not.toContain("assets");

        // Expired yesterday → off
        await api().put(`/platform/companies/${companyId}/modules/maintenance`).set(as(owner)).send({ enabled: true, expiresAt: "2020-01-31" }).expect(200);
        await api().get("/assets").set(as(e2eAdmin)).expect(403);

        // On again → 200, the role permissions were never touched
        await api().put(`/platform/companies/${companyId}/modules/maintenance`).set(as(owner)).send({ enabled: true }).expect(200);
        await api().get("/assets").set(as(e2eAdmin)).expect(200);
        const partial = await prisma.role.findFirstOrThrow({ where: { companyId, name: "Partial Access Admin" }, select: { permissions: true } });
        expect(partial.permissions).toContain("assets.view");

        // A module that isn't built yet can't be turned on
        await api().put(`/platform/companies/${companyId}/modules/visitors`).set(as(owner)).send({ enabled: true }).expect(400);

        // ---------- Suspend ----------
        await api().patch(`/platform/companies/${companyId}/status`).set(as(owner)).send({ status: "INACTIVE" }).expect(400); // reason required
        await api().patch(`/platform/companies/${companyId}/status`).set(as(support)).send({ status: "INACTIVE", reason: "Unpaid" }).expect(403); // Support can't
        await api().patch(`/platform/companies/${companyId}/status`).set(as(owner)).send({ status: "INACTIVE", reason: "Unpaid invoice" }).expect(200);
        const refused = await api().post("/auth/login").send({ email: E2E_ADMIN, password: "E2eAdmin123" }).expect(403);
        expect(refused.body.message).toBe("Your company's account is suspended — please contact iProtek");
        await api().get("/buildings").set(as(e2eAdmin)).expect(401); // the old token stops working

        await api().patch(`/platform/companies/${companyId}/status`).set(as(owner)).send({ status: "ACTIVE" }).expect(200);
        await login(E2E_ADMIN, "E2eAdmin123");
    });

    it("support visit: read-only GET works, writes 403, everything logged, exit ends the token", async () => {
        const visit = await api().post(`/platform/companies/${imsId}/support-sessions`).set(as(support)).send({}).expect(201);
        visits.push(visit.body.sessionId);
        expect(visit.body.mode).toBe("READ_ONLY");
        const token = visit.body.token as string;

        await api().get("/buildings").set(as(token)).expect(200);
        const me = await api().get("/auth/me").set(as(token)).expect(200);
        expect(me.body).toMatchObject({ kind: "support", company: { code: "TNT-0001" }, support: { mode: "READ_ONLY" } });
        const write = await api().post("/buildings").set(as(token)).send({}).expect(403);
        expect(write.body.message).toBe("Read-only support access — you can look but not change anything");
        await api().get("/platform/companies").set(as(token)).expect(403); // the support token isn't a platform token

        // 4 requests → 4 log rows (method, path, status; no bodies)
        expect(await waitForActions(visit.body.sessionId, 4)).toBe(4);
        const log = await api().get(`/platform/companies/${imsId}/support-log`).set(as(owner)).expect(200);
        const logged = log.body.find((s: { id: string }) => s.id === visit.body.sessionId);
        expect(logged.actions.map((a: { method: string; statusCode: number }) => `${a.method} ${a.statusCode}`)).toEqual(
            expect.arrayContaining(["GET 200", "POST 403", "GET 403"]),
        );

        // Exit → the token is refused at once
        await api().post(`/platform/support-sessions/${visit.body.sessionId}/end`).set(as(support)).expect(200);
        await api().get("/buildings").set(as(token)).expect(401);
    });

    it("full access (Platform Owner) needs a reason of at least 10 characters", async () => {
        await api().post(`/platform/companies/${imsId}/support-sessions`).set(as(owner)).send({ reason: "help" }).expect(400);
        const visit = await api().post(`/platform/companies/${imsId}/support-sessions`).set(as(owner)).send({ reason: "Ticket 4512: fix a unit number" }).expect(201);
        visits.push(visit.body.sessionId);
        expect(visit.body.mode).toBe("FULL");
        const me = await api().get("/auth/me").set(as(visit.body.token)).expect(200);
        expect(me.body.role.permissions).toEqual(["*"]);
        expect(me.body.support.reason).toBe("Ticket 4512: fix a unit number");
        await api().post(`/platform/support-sessions/${visit.body.sessionId}/end`).set(as(owner)).expect(200);
    });

    it("IMS never sees TNT-0002's data", async () => {
        const demo = await prisma.building.findFirstOrThrow({ where: { company: { code: "TNT-0002" } }, select: { id: true } });
        const list = await api().get("/buildings").set(as(imsAdmin)).expect(200);
        expect(list.body.map((b: { id: string }) => b.id)).not.toContain(demo.id);
        await api().get(`/buildings/${demo.id}`).set(as(imsAdmin)).expect(404);

        // And TNT-0002 (no maintenance) gets the subscription message
        const demoAdmin = await login("admin@demo.qa", "Admin@123");
        await api().get("/assets").set(as(demoAdmin)).expect(403);
        const me = await api().get("/auth/me").set(as(demoAdmin)).expect(200);
        expect(me.body.company.modules).not.toContain("maintenance");
    });
});
