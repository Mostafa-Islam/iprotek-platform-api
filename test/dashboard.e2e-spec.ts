/**
 * File: test/dashboard.e2e-spec.ts
 * Purpose: End-to-end tests of the home dashboard against the SEEDED dev database (read only — logins add LOGIN audit
 *          rows, like every e2e file). Every dashboard number must equal the list it links to:
 *          - admin: overdue / due today / waiting for review / low + out of stock / PPM due in 7 days / warranties
 *            expiring = the length of /work-orders?overdue=true, ?due=today, /work-requests?status=SUBMITTED,APPROVED,
 *            /parts?stock=LOW,OUT, /ppm?due=week, /assets?warranty=soon
 *          - technician (scope own): "own" view only, overdue = their own /work-orders?overdue=true; no core sections,
 *            no recent activity (no audit-log.view)
 *          - resident: only "my requests"
 *          - TNT-0002 (no Asset & Maintenance): /maintenance/dashboard 403, /dashboard/core 200
 *          - /dashboard/weather: every company login gets 200 { weather: null } (WEATHER=off in the e2e config — the
 *            tests never call the internet); no weather section in /dashboard/core; no token → 401
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";

describe("Dashboard (e2e)", () => {
    let app: INestApplication<App>;
    let admin: string; // tokens
    let tech: string;
    let resident: string;
    let demo: string;

    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const api = () => request(app.getHttpServer());
    const login = async (email: string, password: string) => (await api().post("/auth/login").send({ email, password }).expect(200)).body.accessToken as string;
    const get = async (token: string, path: string) => (await api().get(path).set(as(token)).expect(200)).body;

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        const prisma = app.get(PrismaService);
        // The seeded resident login (Requester role)
        const residentLogin = await prisma.user.findFirstOrThrow({ where: { company: { code: "TNT-0001" }, resident: { isNot: null } }, select: { email: true } });

        admin = await login("admin@ims.qa", "Admin@123");
        tech = await login("rajesh.kumar@ims.qa", "Tech@1234");
        resident = await login(residentLogin.email, "Resident@123");
        demo = await login("admin@demo.qa", "Admin@123");
    });

    afterAll(async () => {
        await app.close();
    });

    it("admin: every number equals the list it links to", async () => {
        const d = await get(admin, "/maintenance/dashboard");
        expect(d.view).toBe("company");
        expect(d.kpis.overdue).toBe((await get(admin, "/work-orders?overdue=true")).length);
        expect(d.kpis.dueToday).toBe((await get(admin, "/work-orders?due=today")).length);
        expect(d.kpis.completedThisMonth).toBe((await get(admin, "/work-orders?completed=month")).length);
        expect(d.kpis.openWorkOrders).toBe((await get(admin, "/work-orders?status=OPEN,IN_PROGRESS,ON_HOLD")).length);
        expect(d.kpis.waitingReview).toBe((await get(admin, "/work-requests?status=SUBMITTED,APPROVED")).length);
        expect(d.kpis.underMaintenance).toBe((await get(admin, "/assets?status=UNDER_MAINTENANCE")).length);
        expect(d.kpis.stock.low + d.kpis.stock.out).toBe((await get(admin, "/parts?stock=LOW,OUT")).parts.length);
        expect(d.lists.overdueWorkOrders.total).toBe(d.kpis.overdue);
        expect(d.lists.ppmDue.total).toBe((await get(admin, "/ppm?due=week")).plans.length);
        expect(d.lists.warranties.total).toBe((await get(admin, "/assets?warranty=soon")).length);
        expect(d.lists.overdueWorkOrders.rows.length).toBeLessThanOrEqual(5);
        expect(d.trend.days).toHaveLength(30);
    });

    it("admin: PPM compliance this month = the PPM Compliance report for the month", async () => {
        const d = await get(admin, "/maintenance/dashboard");
        const report = await get(admin, `/reports/ppm?from=${d.kpis.ppmCompliance.from}&to=${d.kpis.ppmCompliance.to}`);
        expect(d.kpis.ppmCompliance.value).toBe(report.kpis.find((k: { label: string }) => k.label === "Compliance").value);
    });

    it("admin: core sections with recent activity", async () => {
        const core = await get(admin, "/dashboard/core");
        expect(core.locations.buildings).toBe((await get(admin, "/buildings")).length);
        expect(core.people.activeResidents).toBe((await get(admin, "/residents?status=ACTIVE")).length);
        expect(core.activity.rows.length).toBeGreaterThan(0);
    });

    it("technician: only their own work, no company numbers and no recent activity", async () => {
        const d = await get(tech, "/maintenance/dashboard");
        expect(d.view).toBe("own");
        expect(d.kpis).toBeUndefined();
        expect(d.myWork.overdue).toBe((await get(tech, "/work-orders?overdue=true")).length);
        expect(d.myWork.dueToday).toBe((await get(tech, "/work-orders?due=today")).length);
        const core = await get(tech, "/dashboard/core");
        expect(core.activity).toBeUndefined();
        expect(core.locations).toBeUndefined();
    });

    it("resident: only their requests", async () => {
        const d = await get(resident, "/maintenance/dashboard");
        expect(d).toMatchObject({ view: "own", myRequests: { canCreate: true } });
        expect(d.myWork).toBeUndefined();
        expect(d.myRequests.open).toBe((await get(resident, "/work-requests?status=SUBMITTED,APPROVED")).length);
    });

    it("a company without Asset & Maintenance gets no maintenance widgets", async () => {
        await api().get("/maintenance/dashboard").set(as(demo)).expect(403);
        const core = await get(demo, "/dashboard/core");
        expect(core.locations.buildings).toBeGreaterThan(0);
    });

    it("weather has its own route for every company user (off in tests → null) and is not part of /dashboard/core", async () => {
        for (const token of [admin, tech, resident, demo]) expect(await get(token, "/dashboard/weather")).toEqual({ weather: null });
        const core = await get(admin, "/dashboard/core");
        expect(core).not.toHaveProperty("weather");
        expect(core.activity.rows.some((r: { action: string }) => r.action === "LOGIN")).toBe(false); // no logins in recent activity
        await api().get("/dashboard/weather").expect(401);
    });
});
