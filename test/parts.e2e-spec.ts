/**
 * File: test/parts.e2e-spec.ts
 * Purpose: End-to-end tests of spare parts against the SEEDED dev database (run `npx prisma db seed` first;
 *          Docker + .env needed). The test makes its own vendor, 2 stores, 1 part and 2 work orders, so the
 *          seeded stock is never touched, and removes everything at the end.
 *          Covers: validation (400), receive (unit cost = latest price), transfer + adjust, never below 0 (409),
 *          issue on a work order → parts cost, return (never more than issued, 409), cancel → automatic return,
 *          no parts on a cancelled work order (409), delete guards (work order / part / store / vendor → 409),
 *          technician scope (other work order 404, stock actions 403, own work order OK).
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";

describe("Spare parts (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let rajesh: string;

    // Seeded ids
    let buildingId: string; // Pearl Tower
    let partCategoryId: string;
    let rajeshStaffId: string;
    let otherStaffId: string; // EMP-0002 (not Rajesh)

    // Made by the test (cleaned up at the end)
    let vendorId: string;
    let storeA: string;
    let storeB: string;
    let partId: string;
    const workOrders: string[] = [];

    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const api = () => request(app.getHttpServer());

    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // Quantity of the test part in one store (from the API detail)
    async function stockIn(storeId: string) {
        const res = await api().get(`/parts/${partId}`).set(as(admin)).expect(200);
        return (res.body.stock as { storeId: string; quantity: number }[]).find((s) => s.storeId === storeId)?.quantity ?? 0;
    }

    // A work order in Pearl Tower assigned to one staff member
    async function createWorkOrder(staffId: string) {
        const res = await api()
            .post("/work-orders")
            .set(as(admin))
            .send({ title: "E2E parts work order", description: "Created by the e2e test — safe to delete.", buildingId, assigneeIds: [staffId] })
            .expect(201);
        workOrders.push(res.body.id);
        return res.body.id as string;
    }

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        admin = await login("admin@ims.qa", "Admin@123");
        rajesh = await login("rajesh.kumar@ims.qa", "Tech@1234");

        const company = { company: { code: "TNT-0001" } };
        buildingId = (await prisma.building.findFirstOrThrow({ where: { ...company, code: "BLD-001" }, select: { id: true } })).id;
        partCategoryId = (await prisma.category.findFirstOrThrow({ where: { ...company, type: "PART" }, select: { id: true } })).id;
        rajeshStaffId = (await prisma.staff.findFirstOrThrow({ where: { ...company, employeeId: "EMP-0001" }, select: { id: true } })).id;
        otherStaffId = (await prisma.staff.findFirstOrThrow({ where: { ...company, employeeId: "EMP-0002" }, select: { id: true } })).id;

        // Own vendor, stores and part
        vendorId = (await api().post("/vendors").set(as(admin)).send({ name: "E2E Vendor", phone: "+974 44000000", serviceIds: [] }).expect(201)).body.id;
        storeA = (await api().post("/stores").set(as(admin)).send({ name: "E2E Store A", status: "ACTIVE" }).expect(201)).body.id;
        storeB = (await api().post("/stores").set(as(admin)).send({ name: "E2E Store B", status: "ACTIVE" }).expect(201)).body.id;
        partId = (
            await api()
                .post("/parts")
                .set(as(admin))
                .send({ name: "E2E filter", categoryId: partCategoryId, unit: "PCS", unitCost: 10, minQuantity: 5, compatibleAssetIds: [] })
                .expect(201)
        ).body.id;
    });

    afterAll(async () => {
        // History first (NoAction links), then the work orders (lines + activity cascade), then the rest
        await prisma.partMovement.deleteMany({ where: { partId } });
        await prisma.workOrder.deleteMany({ where: { id: { in: workOrders } } });
        await prisma.part.deleteMany({ where: { id: partId } });
        await prisma.store.deleteMany({ where: { id: { in: [storeA, storeB] } } });
        await prisma.vendor.deleteMany({ where: { id: vendorId } });
        await app.close();
    });

    it("refuses invalid stock actions (400)", async () => {
        // pcs are whole numbers
        await api().post(`/parts/${partId}/receive`).set(as(admin)).send({ storeId: storeA, quantity: 1.5, unitCost: 12 }).expect(400);
        // same store twice
        await api().post(`/parts/${partId}/transfer`).set(as(admin)).send({ fromStoreId: storeA, toStoreId: storeA, quantity: 1 }).expect(400);
        // a count correction needs a reason
        await api().post(`/parts/${partId}/adjust`).set(as(admin)).send({ storeId: storeA, newQuantity: 3, reason: "" }).expect(400);
        // a +974 phone has 8 digits
        await api().post("/vendors").set(as(admin)).send({ name: "E2E Bad Phone", phone: "+974 1234", serviceIds: [] }).expect(400);
    });

    it("receive → transfer → adjust, never below 0 (409)", async () => {
        await api().post(`/parts/${partId}/receive`).set(as(admin)).send({ storeId: storeA, quantity: 10, unitCost: 12, vendorId, reference: "E2E-INV-1" }).expect(200);
        expect(await stockIn(storeA)).toBe(10);

        // Receiving sets the part's cost to the latest price; the movement keeps its own
        const part = (await api().get(`/parts/${partId}`).set(as(admin)).expect(200)).body;
        expect(part.unitCost).toBe(12);
        expect(part.stockStatus).toBe("IN_STOCK");
        expect(part.movements[0]).toMatchObject({ type: "RECEIVE", quantity: 10, balanceAfter: 10, unitCost: 12 });

        await api().post(`/parts/${partId}/transfer`).set(as(admin)).send({ fromStoreId: storeA, toStoreId: storeB, quantity: 4 }).expect(200);
        expect(await stockIn(storeA)).toBe(6);
        expect(await stockIn(storeB)).toBe(4);

        const short = await api().post(`/parts/${partId}/transfer`).set(as(admin)).send({ fromStoreId: storeA, toStoreId: storeB, quantity: 20 }).expect(409);
        expect(short.body.message).toBe("Only 6 pcs left in E2E Store A");

        // Count correction: B has 3, not 4 → the movement keeps −1
        await api().post(`/parts/${partId}/adjust`).set(as(admin)).send({ storeId: storeB, newQuantity: 3, reason: "E2E count" }).expect(200);
        const after = (await api().get(`/parts/${partId}`).set(as(admin)).expect(200)).body;
        expect(after.movements[0]).toMatchObject({ type: "ADJUST", quantity: -1, balanceAfter: 3, note: "E2E count" });
        expect(after.onHand).toBe(9);
    });

    it("issue on a work order → parts cost; return; cancel returns the rest", async () => {
        const wo = await createWorkOrder(rajeshStaffId);

        await api().post(`/work-orders/${wo}/parts`).set(as(admin)).send({ partId, storeId: storeA, quantity: 5 }).expect(201);
        expect(await stockIn(storeA)).toBe(1);
        const short = await api().post(`/work-orders/${wo}/parts`).set(as(admin)).send({ partId, storeId: storeA, quantity: 2 }).expect(409);
        expect(short.body.message).toBe("Only 1 pcs left in E2E Store A");

        // Cost frozen at 12 per piece
        let detail = (await api().get(`/work-orders/${wo}`).set(as(admin)).expect(200)).body;
        expect(detail.partsCost).toBe(60);
        expect(detail.parts[0]).toMatchObject({ quantity: 5, returnedQuantity: 0, unitCost: 12, returnable: 5, cost: 60 });
        const lineId = detail.parts[0].id as string;

        // Return 2 (back to Store A); more than what is left → 409
        await api().post(`/work-orders/${wo}/parts/${lineId}/return`).set(as(admin)).send({ quantity: 2 }).expect(200);
        expect(await stockIn(storeA)).toBe(3);
        await api().post(`/work-orders/${wo}/parts/${lineId}/return`).set(as(admin)).send({ quantity: 4 }).expect(409);
        detail = (await api().get(`/work-orders/${wo}`).set(as(admin)).expect(200)).body;
        expect(detail.partsCost).toBe(36);

        // Cancel → the 3 still issued go back automatically
        await api().post(`/work-orders/${wo}/status`).set(as(admin)).send({ status: "CANCELLED" }).expect(200);
        expect(await stockIn(storeA)).toBe(6);
        detail = (await api().get(`/work-orders/${wo}`).set(as(admin)).expect(200)).body;
        expect(detail.partsCost).toBe(0);
        expect((detail.activity as { message: string }[]).some((a) => a.message.startsWith("Returned to stock (cancelled): 3 pcs"))).toBe(true);

        // Finished → no more parts; parts history → can't be deleted
        await api().post(`/work-orders/${wo}/parts`).set(as(admin)).send({ partId, storeId: storeA, quantity: 1 }).expect(409);
        const del = await api().delete(`/work-orders/${wo}`).set(as(admin)).expect(409);
        expect(del.body.message).toContain("parts history");
    });

    it("technician: own work orders only (404 otherwise), no stock actions (403)", async () => {
        const notMine = await createWorkOrder(otherStaffId);
        await api().post(`/work-orders/${notMine}/parts`).set(as(rajesh)).send({ partId, storeId: storeA, quantity: 1 }).expect(404);
        await api().post(`/parts/${partId}/receive`).set(as(rajesh)).send({ storeId: storeA, quantity: 1, unitCost: 12 }).expect(403);
        await api().get(`/parts/${partId}`).set(as(rajesh)).expect(200); // spare-parts.view

        const mine = await createWorkOrder(rajeshStaffId);
        const options = await api().get(`/work-orders/${mine}/parts-options`).set(as(rajesh)).expect(200);
        expect((options.body as { id: string }[]).some((p) => p.id === partId)).toBe(true);
        await api().post(`/work-orders/${mine}/parts`).set(as(rajesh)).send({ partId, storeId: storeA, quantity: 1 }).expect(201);
        expect(await stockIn(storeA)).toBe(5);
    });

    it("delete guards: part, store and vendor with history (409)", async () => {
        const part = await api().delete(`/parts/${partId}`).set(as(admin)).expect(409);
        expect(part.body.message).toContain("deactivate");
        await api().delete(`/stores/${storeA}`).set(as(admin)).expect(409);
        const vendor = await api().delete(`/vendors/${vendorId}`).set(as(admin)).expect(409);
        expect(vendor.body.message).toContain("stock receipt");
    });
});
