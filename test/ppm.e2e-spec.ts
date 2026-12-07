/**
 * File: test/ppm.e2e-spec.ts
 * Purpose: End-to-end tests of PPM plans against the SEEDED dev database (run `npx prisma db seed` first;
 *          Docker + .env needed). vitest.config.e2e.ts turns the timer off (PPM_SCHEDULER=off) and allows
 *          POST /ppm/run "asOf" (PPM_ALLOW_ASOF=true); every run is limited to the test's own plan (planId),
 *          so the seeded plans are never moved on. Removes everything it creates at the end.
 *          Covers: create + validation (400), generate (checklist copied, no duplicate, "previous still open"),
 *          checklist before completing, SINGLE mode, pause / resume, generate now, delete (409 / 200),
 *          asset dispose guard (409), technician scope (404 / 403).
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";

// "2026-03-01" + n days
const plusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe("PPM plans (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let rajesh: string;
    let today: string; // company "today"
    const createdPlans: string[] = []; // cleaned up at the end

    // Seeded ids
    let buildingId: string; // Pearl Tower (Rajesh works there)
    let otherBuildingAssetId: string;
    let assetA: { id: string; assetCode: string }; // two ACTIVE assets in Pearl Tower without plans or work orders
    let assetB: { id: string; assetCode: string };
    let pmCategoryId: string;
    let woCategoryId: string;
    let rajeshStaffId: string;

    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const api = () => request(app.getHttpServer());

    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // A valid plan body (weekly from today, 2 days lead, Rajesh, 3 checks); override what a test needs
    const body = (over: Record<string, unknown> = {}) => ({
        title: "E2E weekly check",
        description: "Created by the e2e test — safe to delete.",
        categoryId: pmCategoryId,
        workOrderCategoryId: woCategoryId,
        priority: "MEDIUM",
        buildingId,
        assetIds: [assetA.id],
        workOrderMode: "PER_ASSET",
        assignmentMode: "STAFF",
        assigneeIds: [rajeshStaffId],
        tasks: ["Check A", "Check B", "Check C"],
        frequencyUnit: "WEEK",
        interval: 1,
        startDate: today,
        leadDays: 2,
        ...over,
    });

    async function createPlan(over: Record<string, unknown> = {}) {
        const res = await api().post("/ppm").set(as(admin)).send(body(over)).expect(201);
        createdPlans.push(res.body.id);
        return res.body as { id: string; planNumber: string };
    }

    // POST /ppm/run for ONE plan "as if today were" asOf
    async function run(planId: string, asOf: string) {
        const res = await api().post("/ppm/run").set(as(admin)).send({ planId, asOf }).expect(200);
        return res.body as { workOrders: string[] };
    }

    const workOrdersOf = (planId: string) =>
        prisma.workOrder.findMany({ where: { ppmPlanId: planId }, orderBy: { dueDate: "asc" }, include: { tasks: { orderBy: { sortOrder: "asc" } }, assignees: true, ppmAssets: true } });

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        admin = await login("admin@ims.qa", "Admin@123");
        rajesh = await login("rajesh.kumar@ims.qa", "Tech@1234");
        today = (await api().get("/ppm").set(as(admin)).expect(200)).body.today;

        const company = { company: { code: "TNT-0001" } };
        buildingId = (await prisma.building.findFirstOrThrow({ where: { ...company, code: "BLD-001" }, select: { id: true } })).id;
        otherBuildingAssetId = (await prisma.asset.findFirstOrThrow({ where: { ...company, building: { code: "BLD-002" }, status: "ACTIVE" }, select: { id: true } })).id;
        const free = await prisma.asset.findMany({
            where: { ...company, buildingId, status: "ACTIVE", ppmPlans: { none: {} }, workOrders: { none: {} }, ppmWorkOrders: { none: {} } },
            orderBy: { assetCode: "asc" },
            take: 2,
            select: { id: true, assetCode: true },
        });
        [assetA, assetB] = free;
        pmCategoryId = (await prisma.category.findFirstOrThrow({ where: { ...company, type: "PM" }, select: { id: true } })).id;
        woCategoryId = (await prisma.category.findFirstOrThrow({ where: { ...company, type: "WORK_ORDER" }, select: { id: true } })).id;
        rajeshStaffId = (await prisma.staff.findFirstOrThrow({ where: { ...company, employeeId: "EMP-0001" }, select: { id: true } })).id;
    });

    afterAll(async () => {
        // Work orders of the test plans (checklist + activity cascade), then the plans
        await prisma.workOrder.deleteMany({ where: { ppmPlanId: { in: createdPlans } } });
        await prisma.ppmPlan.deleteMany({ where: { id: { in: createdPlans } } });
        await prisma.asset.updateMany({ where: { id: { in: [assetA.id, assetB.id] }, status: "UNDER_MAINTENANCE" }, data: { status: "ACTIVE" } });
        await app.close();
    });

    it("has two free assets to test with", () => {
        expect(assetA?.id).toBeTruthy();
        expect(assetB?.id).toBeTruthy();
    });

    it("refuses invalid plans (400)", async () => {
        // "Create 7 days before" on a weekly plan would stack work orders
        await api().post("/ppm").set(as(admin)).send(body({ leadDays: 7 })).expect(400);
        // Asset in another building
        await api().post("/ppm").set(as(admin)).send(body({ assetIds: [otherBuildingAssetId] })).expect(400);
        // A WORK_ORDER category where a PM category is needed
        await api().post("/ppm").set(as(admin)).send(body({ categoryId: woCategoryId })).expect(400);
        // STAFF mode without anyone
        await api().post("/ppm").set(as(admin)).send(body({ assigneeIds: [] })).expect(400);
        // Every 30 months is out of range
        await api().post("/ppm").set(as(admin)).send(body({ frequencyUnit: "MONTH", interval: 30 })).expect(400);
    });

    it("creates, generates with the checklist, never duplicates, marks 'previous still open'", async () => {
        const plan = await createPlan();
        const detail = await api().get(`/ppm/${plan.id}`).set(as(admin)).expect(200);
        expect(plan.planNumber).toMatch(/^PPM-\d{4}$/);
        expect(detail.body.nextDueDate.slice(0, 10)).toBe(today);

        // Due today → created
        const first = await run(plan.id, today);
        expect(first.workOrders).toHaveLength(1);
        // Same day again → nothing new
        expect((await run(plan.id, today)).workOrders).toHaveLength(0);

        let orders = await workOrdersOf(plan.id);
        expect(orders).toHaveLength(1);
        expect(orders[0].assetId).toBe(assetA.id);
        expect(orders[0].tasks.map((t) => t.title)).toEqual(["Check A", "Check B", "Check C"]);
        expect(orders[0].assignees.map((s) => s.id)).toEqual([rajeshStaffId]);
        expect(orders[0].ppmPreviousOpen).toBe(false);

        // 5 days later the next one (due today + 7, lead 2) is created while the first is still open
        expect((await run(plan.id, plusDays(today, 5))).workOrders).toHaveLength(1);
        orders = await workOrdersOf(plan.id);
        expect(orders).toHaveLength(2);
        expect(orders[1].dueDate?.toISOString().slice(0, 10)).toBe(plusDays(today, 7));
        expect(orders[1].ppmPreviousOpen).toBe(true);

        // The work order shows its plan
        const wo = await api().get(`/work-orders/${orders[0].id}`).set(as(admin)).expect(200);
        expect(wo.body.ppmPlan.planNumber).toBe(plan.planNumber);
        expect(wo.body.tasks).toHaveLength(3);
    });

    it("needs every checklist item ticked before completing", async () => {
        const planId = createdPlans[0];
        const [wo] = await workOrdersOf(planId);
        const status = (s: string, extra: Record<string, unknown> = {}) => api().post(`/work-orders/${wo.id}/status`).set(as(rajesh)).send({ status: s, ...extra });

        await status("IN_PROGRESS").expect(200);
        const refused = await status("COMPLETED", { notes: "Done" }).expect(400);
        expect(JSON.stringify(refused.body)).toContain("3 left");

        // The assigned technician ticks the items
        for (const t of wo.tasks) await api().patch(`/work-orders/${wo.id}/tasks/${t.id}`).set(as(rajesh)).send({ done: true }).expect(200);
        await status("COMPLETED", { notes: "Done" }).expect(200);

        // Finished → the checklist is locked
        await api().patch(`/work-orders/${wo.id}/tasks/${wo.tasks[0].id}`).set(as(rajesh)).send({ done: false }).expect(409);
    });

    it("pause stops new work orders and keeps the old ones; resume continues from today", async () => {
        const planId = createdPlans[0];
        await api().post(`/ppm/${planId}/pause`).set(as(admin)).expect(200);
        await api().post(`/ppm/${planId}/pause`).set(as(admin)).expect(409);

        const before = await workOrdersOf(planId);
        expect((await run(planId, plusDays(today, 12))).workOrders).toHaveLength(0);
        const after = await workOrdersOf(planId);
        expect(after.map((w) => [w.id, w.status])).toEqual(before.map((w) => [w.id, w.status]));

        // Generate now is refused while paused
        await api().post(`/ppm/${planId}/generate`).set(as(admin)).expect(409);

        // Resume: next due date after the last generated one (today + 7) → today + 14
        const resumed = await api().post(`/ppm/${planId}/resume`).set(as(admin)).expect(200);
        expect(resumed.body.nextDueDate).toBe(plusDays(today, 14));

        // Generate now: that due date at once
        const now = await api().post(`/ppm/${planId}/generate`).set(as(admin)).expect(200);
        expect(now.body.workOrders).toHaveLength(1);
        expect(now.body.nextDueDate).toBe(plusDays(today, 21));
    });

    it("SINGLE mode makes one work order listing every asset", async () => {
        const plan = await createPlan({ title: "E2E single", assetIds: [assetA.id, assetB.id], workOrderMode: "SINGLE" });
        const res = await api().post(`/ppm/${plan.id}/generate`).set(as(admin)).expect(200);
        expect(res.body.workOrders).toHaveLength(1);
        const [wo] = await workOrdersOf(plan.id);
        expect(wo.assetId).toBeNull();
        expect(wo.ppmAssets.map((a) => a.id).sort()).toEqual([assetA.id, assetB.id].sort());
    });

    it("guards: plan with work orders (409), plan without (200), asset in an active plan can't be disposed (409)", async () => {
        await api().delete(`/ppm/${createdPlans[0]}`).set(as(admin)).expect(409);

        const empty = await createPlan({ title: "E2E delete me", assetIds: [] });
        await api().delete(`/ppm/${empty.id}`).set(as(admin)).expect(200);

        // Asset B is in the ACTIVE "E2E single" plan → can't be disposed
        const asset = (await api().get(`/assets/${assetB.id}`).set(as(admin)).expect(200)).body;
        const day = (d: string | null) => (d ? d.slice(0, 10) : null);
        const res = await api()
            .patch(`/assets/${assetB.id}`)
            .set(as(admin))
            .send({
                name: asset.name,
                categoryId: asset.categoryId,
                buildingId: asset.buildingId,
                levelId: asset.levelId,
                unitId: asset.unitId,
                purchaseDate: day(asset.purchaseDate),
                installDate: day(asset.installDate),
                warrantyExpiry: day(asset.warrantyExpiry),
                status: "DISPOSED",
                criticality: asset.criticality,
            })
            .expect(409);
        expect(res.body.message).toContain("active PPM plan");
    });

    it("scope: a technician sees only plans naming them (404 otherwise) and can't create (403)", async () => {
        // A plan in Rajesh's building that does NOT name him
        const other = await createPlan({ title: "E2E not Rajesh", assetIds: [], assignmentMode: "SKILL", assigneeIds: [], skill: "Cleaning" });

        const list = await api().get("/ppm").set(as(rajesh)).expect(200);
        const ids = (list.body.plans as { id: string; assignees: { id: string }[] }[]).map((p) => p.id);
        expect(ids).toContain(createdPlans[0]);
        expect(ids).not.toContain(other.id);
        for (const p of list.body.plans as { assignees: { id: string }[] }[]) expect(p.assignees.map((a) => a.id)).toContain(rajeshStaffId);

        await api().get(`/ppm/${other.id}`).set(as(rajesh)).expect(404);
        await api().post("/ppm").set(as(rajesh)).send(body()).expect(403);
    });
});
