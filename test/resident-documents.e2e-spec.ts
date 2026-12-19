/**
 * File: test/resident-documents.e2e-spec.ts
 * Purpose: End-to-end tests of Step 34 (resident documents) against the SEEDED dev database (run `npx prisma db seed`
 *          first; Docker + .env needed). Creates ONE temporary Master Tenant (through the API, so the stay is real), two
 *          temporary roles + logins (documents view only / residents.view only = like the Auditor) and a READ_ONLY support
 *          visit (support@iprotek.qa). Everything is removed by the ids this file created: the documents' stored files,
 *          the resident (+ its stays), the logins, the roles, the visit.
 *          Covers: upload by bytes (fake PDF → 400), the count limit, expiry states + the newest-per-kind rule, the
 *          ?documents= list filter and row summary, applyLease (only with the flag), permissions (technician 403, residents.view
 *          only 403, view-only login can read but not upload), another company 404, READ_ONLY support can view (DOWNLOAD row
 *          as SUPPORT) but not upload, DOWNLOAD rows without content, files removed when the resident is deleted.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { hash } from "bcryptjs";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { StorageService } from "../src/common/storage/storage.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { removeInspections } from "./inspection-cleanup.js";
import { removeCards } from "./step44-cleanup.js";
import { SettingsService } from "../src/settings/settings.service.js";

// Tiny files with real magic bytes (the API never trusts the name or the MIME type)
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const TEXT = Buffer.from("just some text, not a document");

describe("Resident documents (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let storage: StorageService;
    let admin: string; // tokens
    let rajesh: string; // technician
    let demo: string; // TNT-0002 admin
    let viewer: string; // residents.view + resident-documents.view
    let residentsOnly: string; // residents.view only (like the Auditor)
    let imsId: string;
    let today: string; // company "today", YYYY-MM-DD
    let residentId = "";
    const temp = { roleIds: [] as string[], userIds: [] as string[], visits: [] as string[], stayIds: [] as string[] };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const plusDays = (days: number) => new Date(new Date(`${today}T00:00:00.000Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);

    // POST /auth/login → token
    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // A temporary role + ACTIVE login with these permissions
    async function tempLogin(name: string, email: string, permissions: string[]) {
        const role = await prisma.role.create({ data: { companyId: imsId, name, scope: "all", permissions } });
        temp.roleIds.push(role.id);
        const user = await prisma.user.create({ data: { companyId: imsId, roleId: role.id, email, name, passwordHash: await hash("Docs@1234", 10), status: "ACTIVE" } });
        temp.userIds.push(user.id);
        return login(email, "Docs@1234");
    }

    // Upload one document as someone
    const upload = (token: string, fields: Record<string, string>, bytes = PDF, name = "doc.pdf") => {
        let req = api().post(`/residents/${residentId}/documents`).set(as(token));
        for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
        return req.attach("file", bytes, { filename: name, contentType: "application/pdf" });
    };

    const list = async (token = admin) => (await api().get(`/residents/${residentId}/documents`).set(as(token)).expect(200)).body as { id: string; kind: string; expiryState: string; alert: string | null; superseded: boolean; stayId: string | null }[];

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);
        storage = app.get(StorageService);

        imsId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
        today = (await app.get(SettingsService).companyToday("TNT-0001")).toISOString().slice(0, 10);
        admin = await login("admin@ims.qa", "Admin@123");
        rajesh = await login("rajesh.kumar@ims.qa", "Tech@1234");
        demo = await login("admin@demo.qa", "Admin@123");
        viewer = await tempLogin("E2E Docs Viewer", "e2e.docs.viewer@ims.qa", ["residents.view", "resident-documents.view"]);
        residentsOnly = await tempLogin("E2E Residents Only", "e2e.residents.only@ims.qa", ["residents.view"]);

        // A unit without a current Master Tenant → a temporary Master Tenant through the API (opens a real stay)
        const unit = await prisma.unit.findFirstOrThrow({
            where: { companyId: imsId, category: "UNIT", residents: { none: { type: "master_tenant", status: { in: ["ACTIVE", "PENDING"] } } } },
            select: { id: true },
        });
        const res = await api()
            .post("/residents")
            .set(as(admin))
            .send({ unitId: unit.id, type: "master_tenant", name: "E2E Documents Tenant", phone: "+974 55001234", tags: [], appMember: false })
            .expect(201);
        residentId = res.body.id;
    });

    afterAll(async () => {
        // Stored files first (the rows tell where they are), then the records — all by the ids created here
        const docs = await prisma.residentDocument.findMany({ where: { residentId }, select: { storedName: true } });
        await storage.removeQuietly(docs.map((d) => d.storedName));
        temp.stayIds.push(...(await prisma.residentStay.findMany({ where: { residentId }, select: { id: true } })).map((s) => s.id));
        if (residentId) await removeCards(prisma, [residentId]);
        await prisma.resident.deleteMany({ where: { id: residentId } }); // documents cascade
        await removeInspections(prisma, { stayIds: temp.stayIds });
        await prisma.residentStay.deleteMany({ where: { id: { in: temp.stayIds } } });
        await prisma.supportSession.deleteMany({ where: { id: { in: temp.visits } } });
        await prisma.user.deleteMany({ where: { id: { in: temp.userIds } } });
        await prisma.role.deleteMany({ where: { id: { in: temp.roleIds } } });
        await app.close();
    });

    it("uploads a real PDF and a QID photo; the type comes from the bytes", async () => {
        await upload(admin, { kind: "LEASE_CONTRACT", issueDate: plusDays(-300), expiryDate: plusDays(20) }, PDF, "lease.pdf").expect(201);
        await upload(admin, { kind: "QID", expiryDate: plusDays(-5) }, PNG, "qid.png").expect(201);
        const docs = await list();
        expect(docs).toHaveLength(2);
        const leaseDoc = docs.find((d) => d.kind === "LEASE_CONTRACT")!;
        expect(leaseDoc).toMatchObject({ expiryState: "soon", alert: "soon" });
        expect(leaseDoc.stayId).toBeTruthy(); // linked to the open stay
        expect(docs.find((d) => d.kind === "QID")).toMatchObject({ expiryState: "expired", alert: "expired" });
        // The lease dates did NOT change (no applyLease)
        const resident = await api().get(`/residents/${residentId}`).set(as(admin)).expect(200);
        expect(resident.body.leaseStart).toBeNull();
        expect(resident.body.stays.length).toBeGreaterThanOrEqual(1);
    });

    it("refuses a text file named .pdf (400) and a document type that doesn't exist (400)", async () => {
        await upload(admin, { kind: "LEASE_CONTRACT" }, TEXT, "fake.pdf").expect(400);
        await upload(admin, { kind: "DRIVING_LICENCE" }).expect(400);
        await upload(admin, { kind: "QID", issueDate: plusDays(0), expiryDate: plusDays(-1) }).expect(400); // expiry before issue
    });

    it("shows the summary on the residents list and filters with ?documents=", async () => {
        const expired = await api().get("/residents").query({ documents: "expired" }).set(as(admin)).expect(200);
        const row = expired.body.find((r: { id: string }) => r.id === residentId);
        expect(row.documents).toEqual({ total: 2, expiring: 1, expired: 1 });
        const expiring = await api().get("/residents").query({ documents: "expiring" }).set(as(admin)).expect(200);
        expect(expiring.body.some((r: { id: string }) => r.id === residentId)).toBe(true);
        await api().get("/residents").query({ documents: "soon" }).set(as(admin)).expect(400);
    });

    it("a renewed QID clears the alert of the old one (newest expiry per kind)", async () => {
        await upload(admin, { kind: "QID", expiryDate: plusDays(900) }, PNG, "qid-new.png").expect(201);
        const qids = (await list()).filter((d) => d.kind === "QID");
        expect(qids.find((d) => d.superseded)).toMatchObject({ expiryState: "expired", alert: null });
        const expired = await api().get("/residents").query({ documents: "expired" }).set(as(admin)).expect(200);
        expect(expired.body.some((r: { id: string }) => r.id === residentId)).toBe(false);
    });

    it("fills the lease dates only with applyLease", async () => {
        await upload(admin, { kind: "LEASE_CONTRACT", issueDate: plusDays(-10), expiryDate: plusDays(355), applyLease: "true" }, PDF, "lease-2.pdf").expect(201);
        const resident = await api().get(`/residents/${residentId}`).set(as(admin)).expect(200);
        expect(resident.body.leaseStart.slice(0, 10)).toBe(plusDays(-10));
        expect(resident.body.leaseEnd.slice(0, 10)).toBe(plusDays(355));
        const row = await prisma.auditLog.findFirstOrThrow({ where: { entityId: residentId, summary: { contains: "lease-2.pdf" } } });
        expect(row.changes).toMatchObject({ leaseStart: { to: plusDays(-10) } });
    });

    it("logs every open / download as DOWNLOAD, without content", async () => {
        const [doc] = await list();
        const before = await prisma.auditLog.count({ where: { entityId: residentId, action: "DOWNLOAD" } });
        const file = await api().get(`/residents/${residentId}/documents/${doc.id}`).set(as(admin)).expect(200);
        expect(file.headers["content-type"]).toMatch(/application\/pdf|image\/png/);
        await api().get(`/residents/${residentId}/documents/${doc.id}?download=1`).set(as(admin)).expect(200);
        const rows = await prisma.auditLog.findMany({ where: { entityId: residentId, action: "DOWNLOAD" }, orderBy: { createdAt: "desc" }, take: 2 });
        expect(rows).toHaveLength(2);
        expect(await prisma.auditLog.count({ where: { entityId: residentId, action: "DOWNLOAD" } })).toBe(before + 2);
        expect(rows[0].summary).toMatch(/^Downloaded /);
        expect(rows[0].changes).toBeNull();
    });

    it("keeps documents from technicians and from residents.view alone (the Auditor's case)", async () => {
        await api().get(`/residents/${residentId}/documents`).set(as(rajesh)).expect(403);
        await api().get(`/residents/${residentId}/documents`).set(as(residentsOnly)).expect(403);
        // residents.view alone: the list works, without document counts; the documents filter is refused
        const rows = await api().get("/residents").set(as(residentsOnly)).expect(200);
        expect(rows.body.find((r: { id: string }) => r.id === residentId).documents).toBeNull();
        await api().get("/residents").query({ documents: "expired" }).set(as(residentsOnly)).expect(403);
    });

    it("lets a view-only login read but not upload, edit or delete", async () => {
        const [doc] = await list(viewer);
        await api().get(`/residents/${residentId}/documents/${doc.id}`).set(as(viewer)).expect(200);
        await upload(viewer, { kind: "OTHER" }).expect(403);
        await api().patch(`/residents/${residentId}/documents/${doc.id}`).set(as(viewer)).send({ kind: "OTHER" }).expect(403);
        await api().delete(`/residents/${residentId}/documents/${doc.id}`).set(as(viewer)).expect(403);
    });

    it("answers 404 to another company", async () => {
        await api().get(`/residents/${residentId}/documents`).set(as(demo)).expect(404);
    });

    it("READ_ONLY support visit: can view (logged as SUPPORT), can't upload", async () => {
        const supportLogin = await login("support@iprotek.qa", "Support@123");
        const visit = await api().post(`/platform/companies/${imsId}/support-sessions`).set(as(supportLogin)).send({}).expect(201);
        temp.visits.push(visit.body.sessionId);
        const token = visit.body.token as string;

        const [doc] = await list(token);
        await api().get(`/residents/${residentId}/documents/${doc.id}`).set(as(token)).expect(200);
        await upload(token, { kind: "OTHER" }).expect(403);
        const row = await prisma.auditLog.findFirstOrThrow({ where: { entityId: residentId, action: "DOWNLOAD", supportSessionId: visit.body.sessionId } });
        expect(row.actorType).toBe("SUPPORT");
        await api().post(`/platform/support-sessions/${visit.body.sessionId}/end`).set(as(supportLogin)).expect(200);
    });

    it("edits details, refuses a stay of someone else, deletes a document", async () => {
        const docs = await list();
        const other = docs.find((d) => d.kind === "QID" && d.superseded)!;
        await api().patch(`/residents/${residentId}/documents/${other.id}`).set(as(admin)).send({ kind: "QID", title: "Old QID" }).expect(200);
        const foreignStay = await prisma.residentStay.findFirstOrThrow({ where: { companyId: imsId, residentId: { not: residentId } }, select: { id: true } });
        await api().patch(`/residents/${residentId}/documents/${other.id}`).set(as(admin)).send({ kind: "QID", stayId: foreignStay.id }).expect(400);
        await api().delete(`/residents/${residentId}/documents/${other.id}`).set(as(admin)).expect(200);
        expect((await list()).some((d) => d.id === other.id)).toBe(false);
    });

    it("refuses the 31st document", async () => {
        const have = (await list()).length;
        const rows = Array.from({ length: 30 - have }, (_, i) => ({
            companyId: imsId, residentId, kind: "OTHER" as const, fileName: `filler-${i}.pdf`, storedName: `e2e-missing-${i}.pdf`, mimeType: "application/pdf", size: 10, uploadedByName: "E2E",
        }));
        await prisma.residentDocument.createMany({ data: rows }); // rows only (no files) to reach the limit fast
        await upload(admin, { kind: "OTHER" }).expect(400);
        await prisma.residentDocument.deleteMany({ where: { residentId, storedName: { in: rows.map((r) => r.storedName) } } });
    });

    it("removes the stored files when the resident is deleted", async () => {
        const stored = (await prisma.residentDocument.findMany({ where: { residentId }, select: { storedName: true } })).map((d) => d.storedName);
        expect(stored.length).toBeGreaterThan(0);
        temp.stayIds.push(...(await prisma.residentStay.findMany({ where: { residentId }, select: { id: true } })).map((s) => s.id));
        await api().delete(`/residents/${residentId}`).set(as(admin)).expect(200);
        expect(await prisma.residentDocument.count({ where: { residentId } })).toBe(0);
        for (const name of stored) await expect(storage.read(name)).rejects.toBeDefined();
    });
});
