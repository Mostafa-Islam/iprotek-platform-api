/**
 * File: test/work-requests.e2e-spec.ts
 * Purpose: End-to-end tests of work requests against the SEEDED dev database (run `npx prisma db seed` first;
 *          Docker + .env needed). Logs in as the admin, the seeded resident (Requester) and Rajesh (Technician),
 *          and removes everything it creates at the end.
 *          Covers: create, requester scope (can't see / touch other people's requests), photos by magic bytes,
 *          reject (reason required, once), convert (once, links both ways), withdraw (only when submitted).
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { StorageService } from "../src/common/storage/storage.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { removeNotices } from "./step44-cleanup.js";

describe("Work requests (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let resident: string;
    let rajesh: string;
    let residentUserId: string;
    const createdRequests: string[] = []; // cleaned up at the end
    const createdWorkOrders: string[] = [];

    // Bearer header for a token
    const as = (token: string) => ({ authorization: `Bearer ${token}` });

    // POST /auth/login → token
    async function login(email: string, password: string) {
        const res = await request(app.getHttpServer()).post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // A new SUBMITTED request by the resident on their own unit (form-options defaults)
    async function newResidentRequest(title: string) {
        const options = await request(app.getHttpServer()).get("/work-requests/form-options").set(as(resident)).expect(200);
        const res = await request(app.getHttpServer())
            .post("/work-requests")
            .set(as(resident))
            .send({ title, description: "Created by the e2e test — safe to delete.", ...options.body.defaults })
            .expect(201);
        createdRequests.push(res.body.id);
        return res.body as { id: string; requestNumber: string };
    }

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        // The seeded resident with a login (Requester role)
        const residentLogin = await prisma.resident.findFirstOrThrow({ where: { userId: { not: null }, user: { role: { name: "Requester" } } }, select: { email: true, userId: true } });
        residentUserId = residentLogin.userId!;
        admin = await login("admin@ims.qa", "Admin@123");
        resident = await login(residentLogin.email!, "Resident@123");
        rajesh = await login("rajesh.kumar@ims.qa", "Tech@1234");
    });

    afterAll(async () => {
        // Photos (files + rows), requests, then the work orders they created
        const photos = await prisma.workRequestPhoto.findMany({ where: { workRequestId: { in: createdRequests } }, select: { storedName: true } });
        const storage = app.get(StorageService);
        await Promise.all(photos.map((p) => storage.remove(p.storedName)));
        await removeNotices(prisma, createdRequests);
        await prisma.workRequest.deleteMany({ where: { id: { in: createdRequests } } });
        await prisma.workOrder.deleteMany({ where: { id: { in: createdWorkOrders } } });
        await app.close();
    });

    it("lets a requester create a request (WR number, SUBMITTED)", async () => {
        const created = await newResidentRequest("E2E: tap dripping");
        expect(created.requestNumber).toMatch(/^WR-\d{6}$/);
        const detail = await request(app.getHttpServer()).get(`/work-requests/${created.id}`).set(as(resident)).expect(200);
        expect(detail.body.status).toBe("SUBMITTED");
        expect(detail.body.requestedById).toBe(residentUserId);
    });

    it("refuses a bad body and another building for a resident (400)", async () => {
        await request(app.getHttpServer()).post("/work-requests").set(as(resident)).send({ title: "x" }).expect(400);
        const other = await prisma.building.findFirstOrThrow({ where: { code: "BLD-002" }, select: { id: true } });
        const res = await request(app.getHttpServer())
            .post("/work-requests")
            .set(as(resident))
            .send({ title: "E2E: wrong building", description: "Should be refused by the API.", buildingId: other.id })
            .expect(400);
        expect(res.body.message).toContain("your own building");
    });

    it("shows a requester only their own requests (scope)", async () => {
        const list = await request(app.getHttpServer()).get("/work-requests").set(as(resident)).expect(200);
        expect(list.body.length).toBeGreaterThan(0);
        expect(list.body.every((r: { requestedById: string }) => r.requestedById === residentUserId)).toBe(true);

        // Rajesh's request: invisible (404) and untouchable for the resident
        const rajeshRequest = await prisma.workRequest.findFirstOrThrow({ where: { requesterStaffId: { not: null }, status: "SUBMITTED" }, select: { id: true } });
        await request(app.getHttpServer()).get(`/work-requests/${rajeshRequest.id}`).set(as(resident)).expect(404);
        await request(app.getHttpServer()).post(`/work-requests/${rajeshRequest.id}/cancel`).set(as(resident)).expect(404);

        // Rajesh sees his own, never the resident's
        const rajeshList = await request(app.getHttpServer()).get("/work-requests").set(as(rajesh)).expect(200);
        expect(rajeshList.body.some((r: { requestedById: string }) => r.requestedById === residentUserId)).toBe(false);
    });

    it("keeps review for reviewers (403)", async () => {
        const created = await newResidentRequest("E2E: review is not for requesters");
        await request(app.getHttpServer()).post(`/work-requests/${created.id}/approve`).set(as(resident)).expect(403);
        await request(app.getHttpServer()).post(`/work-requests/${created.id}/reject`).set(as(rajesh)).send({ reason: "nope nope" }).expect(403);
    });

    it("accepts real images only (magic bytes), whatever the name says", async () => {
        const created = await newResidentRequest("E2E: photos");
        const fakeJpg = Buffer.from("%PDF-1.7 not an image");
        const realPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

        const refused = await request(app.getHttpServer())
            .post(`/work-requests/${created.id}/photos`)
            .set(as(resident))
            .attach("photos", fakeJpg, { filename: "leak.jpg", contentType: "image/jpeg" })
            .expect(400);
        expect(refused.body.message).toContain("is not a JPG, PNG or WebP image");

        await request(app.getHttpServer()).post(`/work-requests/${created.id}/photos`).set(as(resident)).attach("photos", realPng, { filename: "leak.png", contentType: "image/png" }).expect(201);
        const detail = await request(app.getHttpServer()).get(`/work-requests/${created.id}`).set(as(resident)).expect(200);
        expect(detail.body.photos).toHaveLength(1);
        expect(detail.body.photos[0].mimeType).toBe("image/png");
    });

    it("rejects with a required reason, once; the requester can't edit it afterwards", async () => {
        const created = await newResidentRequest("E2E: to be rejected");
        await request(app.getHttpServer()).post(`/work-requests/${created.id}/reject`).set(as(admin)).send({}).expect(400);
        await request(app.getHttpServer()).post(`/work-requests/${created.id}/reject`).set(as(admin)).send({ reason: "Not our responsibility" }).expect(200);
        await request(app.getHttpServer()).post(`/work-requests/${created.id}/reject`).set(as(admin)).send({ reason: "Again" + "!!!!!" }).expect(409);

        const detail = await request(app.getHttpServer()).get(`/work-requests/${created.id}`).set(as(resident)).expect(200);
        expect(detail.body.status).toBe("REJECTED");
        expect(detail.body.rejectionReason).toBe("Not our responsibility");
        await request(app.getHttpServer())
            .patch(`/work-requests/${created.id}`)
            .set(as(resident))
            .send({ title: "E2E: changed", description: "Trying to change a rejected request.", buildingId: detail.body.buildingId })
            .expect(409);
    });

    it("converts once, links both ways, and lets the requester follow the work order", async () => {
        const created = await newResidentRequest("E2E: to be converted");
        const req = await prisma.workRequest.findUniqueOrThrow({ where: { id: created.id }, select: { buildingId: true, levelId: true, unitId: true, requesterResidentId: true } });
        const category = await prisma.category.findFirstOrThrow({ where: { type: "WORK_ORDER", code: "REP" }, select: { id: true } });
        // A full work-order body, so it passes whatever the company's work-order settings require
        const body = {
            title: "E2E: converted work order",
            description: "From the e2e test",
            categoryId: category.id,
            priority: "MEDIUM",
            buildingId: req.buildingId,
            levelId: req.levelId,
            unitId: req.unitId,
            dueDate: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
            requesterResidentId: req.requesterResidentId,
            assigneeIds: [],
        };

        const converted = await request(app.getHttpServer()).post(`/work-requests/${created.id}/convert`).set(as(admin)).send(body).expect(201);
        createdWorkOrders.push(converted.body.workOrderId);
        expect(converted.body.woNumber).toMatch(/^WO-\d{6}$/);

        // Second convert (double click / second reviewer) → 409, and no second work order
        await request(app.getHttpServer()).post(`/work-requests/${created.id}/convert`).set(as(admin)).send(body).expect(409);
        expect(await prisma.workOrder.count({ where: { title: "E2E: converted work order" } })).toBe(1);

        // Requester: CONVERTED + read-only work-order summary, but no access to the work order itself
        const detail = await request(app.getHttpServer()).get(`/work-requests/${created.id}`).set(as(resident)).expect(200);
        expect(detail.body.status).toBe("CONVERTED");
        expect(detail.body.workOrder.woNumber).toBe(converted.body.woNumber);
        await request(app.getHttpServer()).get(`/work-orders/${converted.body.workOrderId}`).set(as(resident)).expect(403);

        // The work order knows its request, and can't be deleted while linked
        const wo = await request(app.getHttpServer()).get(`/work-orders/${converted.body.workOrderId}`).set(as(admin)).expect(200);
        expect(wo.body.request.requestNumber).toBe(created.requestNumber);
        await request(app.getHttpServer()).delete(`/work-orders/${converted.body.workOrderId}`).set(as(admin)).expect(409);
    });

    it("lets the requester withdraw a submitted request once", async () => {
        const created = await newResidentRequest("E2E: to be withdrawn");
        await request(app.getHttpServer()).post(`/work-requests/${created.id}/cancel`).set(as(resident)).expect(200);
        await request(app.getHttpServer()).post(`/work-requests/${created.id}/cancel`).set(as(resident)).expect(409);
        await request(app.getHttpServer()).post(`/work-requests/${created.id}/approve`).set(as(admin)).expect(409);
    });
});
