/**
 * File: test/photos.e2e-spec.ts
 * Purpose: End-to-end tests of Step 29 (work-order photos, asset files) against the SEEDED dev database
 *          (run `npx prisma db seed` first; Docker + .env needed). Logs in as the admin and the two seeded
 *          technicians, and creates a temporary "assigned" admin (only BLD-002). Everything it creates — work
 *          orders, a request, an asset, the role / user, the stored files — is removed at the end, and the
 *          work-order settings are put back.
 *          Covers: data scope (technician on someone else's work order → 404, assigned admin outside their
 *          buildings → 404, also for downloads), 400 for a wrong file (bytes, not name), 409 after the work order
 *          is finished, the photo limit, the "after photo required" setting, request photos on a converted work
 *          order, uploader-or-edit delete, asset PDF documents + the main photo, files removed with the asset.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { hash } from "bcryptjs";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { StorageService } from "../src/common/storage/storage.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { removeNotices } from "./step44-cleanup.js";

// Tiny files with real magic bytes (the API never trusts the name or the MIME type)
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF");
const TEXT = Buffer.from("just some text, not a photo");

describe("Photos and files (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let storage: StorageService;
    let admin: string; // tokens
    let rajesh: string;
    let rafiq: string;
    let assignedAdmin: string; // only BLD-002
    let companyId: string;
    let bld1: string;
    let rajeshStaffId: string;
    let woCategoryId: string;
    let assetCategoryId: string;
    let savedSetting: { value: Prisma.JsonValue } | null; // work-order settings before the test
    const workOrders: string[] = [];
    const requests: string[] = [];
    const assets: string[] = [];
    const temp = { roleId: "", userId: "" };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });

    // POST /auth/login → token
    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // A new OPEN work order in BLD-001 assigned to Rajesh (a full body: passes whatever the settings require)
    async function newWorkOrder(title: string) {
        const res = await api()
            .post("/work-orders")
            .set(as(admin))
            .send({
                title,
                description: "Created by the e2e test — safe to delete.",
                categoryId: woCategoryId,
                priority: "MEDIUM",
                buildingId: bld1,
                dueDate: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
                assigneeIds: [rajeshStaffId],
            })
            .expect(201);
        workOrders.push(res.body.id);
        return res.body.id as string;
    }

    // Upload photos of one kind as someone
    const uploadPhotos = (token: string, woId: string, kind: string, ...files: { bytes: Buffer; name: string }[]) => {
        let req = api().post(`/work-orders/${woId}/photos`).set(as(token)).field("kind", kind);
        for (const f of files) req = req.attach("photos", f.bytes, { filename: f.name, contentType: "image/jpeg" });
        return req;
    };

    // Status change as the admin
    const move = (woId: string, status: string, notes?: string) => api().post(`/work-orders/${woId}/status`).set(as(admin)).send({ status, notes });

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);
        storage = app.get(StorageService);

        admin = await login("admin@ims.qa", "Admin@123");
        rajesh = await login("rajesh.kumar@ims.qa", "Tech@1234");
        const rafiqEmail = (await prisma.staff.findFirstOrThrow({ where: { company: { code: "TNT-0001" }, employeeId: "EMP-0002" }, select: { email: true } })).email!;
        rafiq = await login(rafiqEmail, "Tech@1234");

        const company = { company: { code: "TNT-0001" } };
        companyId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
        bld1 = (await prisma.building.findFirstOrThrow({ where: { ...company, code: "BLD-001" }, select: { id: true } })).id;
        const bld2 = (await prisma.building.findFirstOrThrow({ where: { ...company, code: "BLD-002" }, select: { id: true } })).id;
        rajeshStaffId = (await prisma.staff.findFirstOrThrow({ where: { ...company, employeeId: "EMP-0001" }, select: { id: true } })).id;
        woCategoryId = (await prisma.category.findFirstOrThrow({ where: { ...company, type: "WORK_ORDER" }, select: { id: true } })).id;
        assetCategoryId = (await prisma.category.findFirstOrThrow({ where: { ...company, type: "ASSET" }, select: { id: true } })).id;
        savedSetting = await prisma.companySetting.findFirst({ where: { companyId, key: "work-orders" }, select: { value: true } });

        // A temporary admin limited to BLD-002 (scope "assigned") who may view / edit assets
        temp.roleId = (await prisma.role.create({ data: { companyId, name: "E2E Assigned Assets", scope: "assigned", permissions: ["assets.view", "assets.edit"] } })).id;
        temp.userId = (
            await prisma.user.create({
                data: { companyId, roleId: temp.roleId, email: "e2e.assigned.assets@ims.qa", name: "E2E Assigned", passwordHash: await hash("Assigned@123", 10), status: "ACTIVE", buildings: { connect: [{ id: bld2 }] } },
            })
        ).id;
        assignedAdmin = await login("e2e.assigned.assets@ims.qa", "Assigned@123");
    });

    afterAll(async () => {
        // Stored files first (rows tell where they are), then the records
        const files = [
            ...(await prisma.workOrderPhoto.findMany({ where: { workOrderId: { in: workOrders } }, select: { storedName: true } })),
            ...(await prisma.workRequestPhoto.findMany({ where: { workRequestId: { in: requests } }, select: { storedName: true } })),
            ...(await prisma.assetFile.findMany({ where: { assetId: { in: assets } }, select: { storedName: true } })),
        ];
        await storage.removeQuietly(files.map((f) => f.storedName));
        await removeNotices(prisma, requests);
        await prisma.workRequest.deleteMany({ where: { id: { in: requests } } });
        await prisma.workOrder.deleteMany({ where: { id: { in: workOrders } } });
        await prisma.asset.deleteMany({ where: { id: { in: assets } } });
        await prisma.user.deleteMany({ where: { id: temp.userId } });
        await prisma.role.deleteMany({ where: { id: temp.roleId } });
        // Work-order settings as they were
        if (savedSetting) await prisma.companySetting.update({ where: { companyId_key: { companyId, key: "work-orders" } }, data: { value: savedSetting.value as Prisma.InputJsonValue } });
        else await prisma.companySetting.deleteMany({ where: { companyId, key: "work-orders" } });
        await app.close();
    });

    // ---------- Work orders ----------

    it("lets the assigned technician add before photos; the timeline says so", async () => {
        const wo = await newWorkOrder("E2E photos: before");
        await uploadPhotos(rajesh, wo, "BEFORE", { bytes: PNG, name: "leak.png" }, { bytes: JPG, name: "pipe.jpg" }).expect(201);

        const detail = (await api().get(`/work-orders/${wo}`).set(as(rajesh)).expect(200)).body;
        expect(detail.photos).toHaveLength(2);
        expect(detail.photos.map((p: { mimeType: string }) => p.mimeType).sort()).toEqual(["image/jpeg", "image/png"]); // from the bytes
        expect(detail.activity.some((a: { type: string; message: string }) => a.type === "PHOTO" && a.message === "Added 2 before photo(s)")).toBe(true);

        // One audit row, file names only
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: wo, summary: { contains: "before photo(s)" } } });
        expect(JSON.stringify(audit.changes)).toContain("leak.png");

        // The file itself, through the same scope
        const file = await api().get(`/work-orders/${wo}/photos/${detail.photos[0].id}`).set(as(rajesh)).expect(200);
        expect(file.headers["content-type"]).toMatch(/^image\//);
    });

    it("keeps other technicians out (404), also for downloads", async () => {
        const wo = await newWorkOrder("E2E photos: scope");
        await uploadPhotos(rajesh, wo, "OTHER", { bytes: PNG, name: "meter.png" }).expect(201);
        const photoId = (await prisma.workOrderPhoto.findFirstOrThrow({ where: { workOrderId: wo }, select: { id: true } })).id;

        await uploadPhotos(rafiq, wo, "AFTER", { bytes: PNG, name: "x.png" }).expect(404);
        await api().get(`/work-orders/${wo}/photos/${photoId}`).set(as(rafiq)).expect(404);
        await api().delete(`/work-orders/${wo}/photos/${photoId}`).set(as(rafiq)).expect(404);
    });

    it("refuses a file that isn't really an image (400) and a wrong kind (400)", async () => {
        const wo = await newWorkOrder("E2E photos: bad files");
        const refused = await uploadPhotos(rajesh, wo, "AFTER", { bytes: TEXT, name: "photo.jpg" }).expect(400);
        expect(refused.body.message).toContain('"photo.jpg" is not a JPG, PNG or WebP image');
        await uploadPhotos(rajesh, wo, "AFTER", { bytes: PDF, name: "report.png" }).expect(400); // a PDF is no photo
        await uploadPhotos(rajesh, wo, "DURING", { bytes: PNG, name: "a.png" }).expect(400);
        expect(await prisma.workOrderPhoto.count({ where: { workOrderId: wo } })).toBe(0); // nothing saved
    });

    it("allows at most 10 photos per work order", async () => {
        const wo = await newWorkOrder("E2E photos: limit");
        const nine = Array.from({ length: 9 }, (_, i) => ({ bytes: PNG, name: `p${i}.png` }));
        await uploadPhotos(admin, wo, "BEFORE", ...nine).expect(201);
        const res = await uploadPhotos(admin, wo, "AFTER", { bytes: PNG, name: "10.png" }, { bytes: PNG, name: "11.png" }).expect(400);
        expect(res.body.message).toBe("At most 10 photos per work order (it has 9)");
    });

    // The setting is company-wide and other e2e files run at the same time (the PPM test completes a work order),
    // so it is switched on only around the checks and switched back at once (afterAll restores the row as well)
    it("needs an after photo to complete when the setting is on", async () => {
        const wo = await newWorkOrder("E2E photos: after photo rule");
        await move(wo, "IN_PROGRESS").expect(200);
        await uploadPhotos(rajesh, wo, "BEFORE", { bytes: PNG, name: "before.png" }).expect(201);

        const settings = (await api().get("/settings/work-orders").set(as(admin)).expect(200)).body;
        await api().put("/settings/work-orders").set(as(admin)).send({ ...settings.value, requireAfterPhotoOnComplete: true }).expect(200);
        try {
            const refused = await move(wo, "COMPLETED", "Fixed the leak").expect(400); // a BEFORE photo doesn't count
            expect(refused.body.message).toBe("Add an after photo before completing");
            await uploadPhotos(rajesh, wo, "AFTER", { bytes: PNG, name: "after.png" }).expect(201);
            await move(wo, "COMPLETED", "Fixed the leak").expect(200);
        } finally {
            await api().put("/settings/work-orders").set(as(admin)).send({ ...settings.value, requireAfterPhotoOnComplete: false }).expect(200);
        }
    });

    it("refuses photo changes on a finished work order (409)", async () => {
        const wo = await newWorkOrder("E2E photos: finished");
        await uploadPhotos(rajesh, wo, "BEFORE", { bytes: PNG, name: "b.png" }).expect(201);
        const photoId = (await prisma.workOrderPhoto.findFirstOrThrow({ where: { workOrderId: wo }, select: { id: true } })).id;
        await move(wo, "CANCELLED", "Not needed").expect(200);

        const add = await uploadPhotos(rajesh, wo, "AFTER", { bytes: PNG, name: "a.png" }).expect(409);
        expect(add.body.message).toBe("Photos can't be added to a cancelled work order");
        await api().delete(`/work-orders/${wo}/photos/${photoId}`).set(as(admin)).expect(409);
        await api().get(`/work-orders/${wo}/photos/${photoId}`).set(as(admin)).expect(200); // still visible
    });

    it("lets the uploader or work-orders.edit delete a photo while open", async () => {
        const wo = await newWorkOrder("E2E photos: delete");
        await uploadPhotos(rajesh, wo, "BEFORE", { bytes: PNG, name: "mine.png" }).expect(201);
        const photo = await prisma.workOrderPhoto.findFirstOrThrow({ where: { workOrderId: wo }, select: { id: true, storedName: true } });

        await api().delete(`/work-orders/${wo}/photos/${photo.id}`).set(as(rajesh)).expect(200);
        expect(await prisma.workOrderPhoto.count({ where: { id: photo.id } })).toBe(0);
        await expect(storage.read(photo.storedName)).rejects.toThrow(); // the file is gone too
    });

    it("shows the request's photos on the work order it was converted to (read-only)", async () => {
        const residentLogin = await prisma.resident.findFirstOrThrow({ where: { userId: { not: null }, user: { role: { name: "Requester" } } }, select: { email: true } });
        const resident = await login(residentLogin.email!, "Resident@123");
        const options = (await api().get("/work-requests/form-options").set(as(resident)).expect(200)).body;
        const wr = (await api().post("/work-requests").set(as(resident)).send({ title: "E2E photos: request", description: "Created by the e2e test — safe to delete.", ...options.defaults }).expect(201)).body;
        requests.push(wr.id);
        await api().post(`/work-requests/${wr.id}/photos`).set(as(resident)).attach("photos", PNG, { filename: "from-tenant.png", contentType: "image/png" }).expect(201);

        const req = await prisma.workRequest.findUniqueOrThrow({ where: { id: wr.id }, select: { buildingId: true, levelId: true, unitId: true, requesterResidentId: true } });
        const converted = await api()
            .post(`/work-requests/${wr.id}/convert`)
            .set(as(admin))
            .send({
                title: "E2E photos: converted",
                description: "From the e2e test",
                categoryId: woCategoryId,
                priority: "MEDIUM",
                buildingId: req.buildingId,
                levelId: req.levelId,
                unitId: req.unitId,
                dueDate: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
                requesterResidentId: req.requesterResidentId,
                assigneeIds: [],
            })
            .expect(201);
        workOrders.push(converted.body.workOrderId);

        const detail = (await api().get(`/work-orders/${converted.body.workOrderId}`).set(as(admin)).expect(200)).body;
        expect(detail.request.photos).toHaveLength(1);
        expect(detail.photos).toHaveLength(0); // not copied: shown "From request"
        await api().get(`/work-orders/${converted.body.workOrderId}/photos/${detail.request.photos[0].id}`).set(as(admin)).expect(200);
    });

    // ---------- Assets ----------

    it("stores asset photos and PDF documents by their bytes; the first photo is the main one", async () => {
        const asset = (await api().post("/assets").set(as(admin)).send({ name: "E2E Asset with files", categoryId: assetCategoryId, buildingId: bld1, status: "ACTIVE", criticality: "LOW" }).expect(201)).body;
        assets.push(asset.id);

        await api()
            .post(`/assets/${asset.id}/files`)
            .set(as(admin))
            .attach("files", PDF, { filename: "manual.pdf", contentType: "application/pdf" })
            .attach("files", PNG, { filename: "front.png", contentType: "image/png" })
            .attach("files", JPG, { filename: "label.jpg", contentType: "image/jpeg" })
            .expect(201);

        const files = (await api().get(`/assets/${asset.id}/files`).set(as(admin)).expect(200)).body as { id: string; kind: string; fileName: string; isMain: boolean }[];
        expect(files.filter((f) => f.kind === "DOCUMENT").map((f) => f.fileName)).toEqual(["manual.pdf"]);
        expect(files.filter((f) => f.isMain).map((f) => f.fileName)).toEqual(["front.png"]);
        expect((await api().get(`/assets/${asset.id}`).set(as(admin)).expect(200)).body.mainPhotoId).toBe(files.find((f) => f.isMain)!.id);

        // Set main → exactly one main photo; a PDF can't be main (400)
        const label = files.find((f) => f.fileName === "label.jpg")!;
        await api().post(`/assets/${asset.id}/files/${label.id}/main`).set(as(admin)).expect(200);
        expect(await prisma.assetFile.findMany({ where: { assetId: asset.id, isMain: true }, select: { id: true } })).toEqual([{ id: label.id }]);
        await api().post(`/assets/${asset.id}/files/${files.find((f) => f.kind === "DOCUMENT")!.id}/main`).set(as(admin)).expect(400);

        // Deleting the main photo passes the mark to the photo left
        await api().delete(`/assets/${asset.id}/files/${label.id}`).set(as(admin)).expect(200);
        expect((await prisma.assetFile.findFirstOrThrow({ where: { assetId: asset.id, isMain: true }, select: { fileName: true } })).fileName).toBe("front.png");
    });

    it("refuses fake PDFs and other files (400)", async () => {
        const assetId = assets[0];
        const fake = await api().post(`/assets/${assetId}/files`).set(as(admin)).attach("files", TEXT, { filename: "warranty.pdf", contentType: "application/pdf" }).expect(400);
        expect(fake.body.message).toContain("is not a JPG, PNG or WebP image or a PDF");
    });

    it("keeps assigned admins to their buildings, also for downloads (404)", async () => {
        const assetId = assets[0];
        const fileId = (await prisma.assetFile.findFirstOrThrow({ where: { assetId }, select: { id: true } })).id;
        await api().get(`/assets/${assetId}/files`).set(as(assignedAdmin)).expect(404);
        await api().get(`/assets/${assetId}/files/${fileId}`).set(as(assignedAdmin)).expect(404);
        await api().post(`/assets/${assetId}/files`).set(as(assignedAdmin)).attach("files", PNG, { filename: "x.png", contentType: "image/png" }).expect(404);
        await api().delete(`/assets/${assetId}/files/${fileId}`).set(as(assignedAdmin)).expect(404);
    });

    it("keeps technicians (assets.view only) from changing files (403)", async () => {
        await api().get(`/assets/${assets[0]}/files`).set(as(rajesh)).expect(200);
        await api().post(`/assets/${assets[0]}/files`).set(as(rajesh)).attach("files", PNG, { filename: "x.png", contentType: "image/png" }).expect(403);
    });

    it("removes the stored files when the asset is deleted", async () => {
        const assetId = assets[0];
        const stored = await prisma.assetFile.findMany({ where: { assetId }, select: { storedName: true } });
        expect(stored.length).toBeGreaterThan(0);
        await api().delete(`/assets/${assetId}`).set(as(admin)).expect(200);
        for (const f of stored) await expect(storage.read(f.storedName)).rejects.toThrow();
    });
});
