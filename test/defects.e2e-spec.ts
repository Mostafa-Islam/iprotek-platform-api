/**
 * File: test/defects.e2e-spec.ts
 * Purpose: End-to-end tests of Step 36 (DLP tracking) against the SEEDED dev database (run `npx prisma db seed` first;
 *          Docker + .env needed). Works in Msheireb Heights (BLD-004), which the seed leaves without a DLP period.
 *          Temporary records (all removed at the end, by the ids this test created): one DLP period, the defects and the
 *          work request / work order this test makes through the API, and their audit rows. Inspections, photos and
 *          timelines go with their defects (cascade).
 *          Covers: the default end date (handover + 12 months), the eligibility rule (covered / before handover), the flow
 *          (assess → send → inspection → rectify → close; a wrong move → 409), an override without / with a reason (audit
 *          row says "override"), convert to a work order once (409 the second time), a work request → defect (once; the
 *          work-order convert is then refused), technician scope (someone else's defect → 404) and permissions (no
 *          defects.edit → 403), another company → 403 (module), closing a period with open defects → 409.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { removeNotices } from "./step44-cleanup.js";

describe("DLP defects (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let rajesh: string; // seeded technician (scope own, defects.view + .create)
    let demo: string; // another company (no Asset & Maintenance)
    let imsId = "";
    let place = { buildingId: "", levelId: "", unitId: "" }; // a unit of BLD-004
    let vendorId = "";
    const temp = { periodId: "", defectIds: [] as string[], workOrderIds: [] as string[], requestIds: [] as string[] };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    // A plain date n days from now (UTC)
    const isoDay = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // A defect through the API (admin, staff source = the admin's name); its id is kept for the clean-up
    async function newDefect(title: string, reportedOn = isoDay(-1)) {
        const res = await api()
            .post("/defects")
            .set(as(admin))
            .send({ title, description: "E2E defect for the DLP tests", severity: "HIGH", ...place, source: "INSPECTION", reporterName: "E2E walk", reportedOn })
            .expect(201);
        temp.defectIds.push(res.body.id);
        return res.body as { id: string; defectNumber: string };
    }
    const defect = async (id: string, token = admin) => (await api().get(`/defects/${id}`).set(as(token)).expect(200)).body;

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        admin = await login("admin@ims.qa", "Admin@123");
        rajesh = await login("rajesh.kumar@ims.qa", "Tech@1234");
        demo = await login("admin@demo.qa", "Admin@123");
        imsId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;

        const building = await prisma.building.findFirstOrThrow({ where: { companyId: imsId, code: "BLD-004" }, select: { id: true } });
        const unit = await prisma.unit.findFirstOrThrow({ where: { buildingId: building.id, category: "UNIT" }, orderBy: { number: "asc" }, select: { id: true, levelId: true } });
        place = { buildingId: building.id, levelId: unit.levelId, unitId: unit.id };
        vendorId = (await prisma.vendor.findFirstOrThrow({ where: { companyId: imsId, status: "ACTIVE", name: "Doha Power & Lighting W.L.L." }, select: { id: true } })).id;
        // The seed leaves BLD-004 without a DLP period — the rule below depends on it
        expect(await prisma.dlpPeriod.count({ where: { buildingId: building.id } })).toBe(0);
    });

    afterAll(async () => {
        try {
            // Only what this test created: audit rows, requests (they point to defects), defects (cascade: inspections,
            // photos, timeline), the work orders it converted, the period
            const ids = [...temp.defectIds, ...temp.workOrderIds, ...temp.requestIds, temp.periodId].filter(Boolean);
            await prisma.auditLog.deleteMany({ where: { companyId: imsId, entityId: { in: ids } } });
            await removeNotices(prisma, temp.requestIds);
            await prisma.workRequest.deleteMany({ where: { id: { in: temp.requestIds } } });
            await prisma.defect.deleteMany({ where: { id: { in: temp.defectIds } } });
            await prisma.workOrder.deleteMany({ where: { id: { in: temp.workOrderIds } } });
            if (temp.periodId) await prisma.dlpPeriod.deleteMany({ where: { id: temp.periodId } });
        } finally {
            await app.close();
        }
    });

    it("adds a DLP period with the default end date (handover + 12 months)", async () => {
        const res = await api().post("/dlp-periods").set(as(admin)).send({ buildingId: place.buildingId, vendorId, handoverDate: "2026-03-15" }).expect(201);
        temp.periodId = res.body.id;
        const period = (await api().get(`/dlp-periods/${temp.periodId}`).set(as(admin)).expect(200)).body;
        expect(period).toMatchObject({ endDate: "2027-03-15T00:00:00.000Z", wholeBuilding: true, status: "ACTIVE" });
    });

    it("answers the eligibility rule: covered on a later day, not before the handover", async () => {
        const covered = await api().get("/defects/eligibility").query({ ...place, reportedOn: isoDay(-1) }).set(as(admin)).expect(200);
        expect(covered.body).toMatchObject({ eligible: true });
        expect(covered.body.reason).toMatch(/^Covered by DLP-\d{4} \(Doha Power & Lighting W\.L\.L\.\) until 15 Mar 2027$/);
        const before = await api().get("/defects/eligibility").query({ ...place, reportedOn: "2026-03-14" }).set(as(admin)).expect(200);
        expect(before.body).toMatchObject({ eligible: false, reason: expect.stringContaining("before the handover") });
    });

    it("runs the flow: assess → send → joint inspection → rectify → close; a wrong move → 409", async () => {
        const d = await newDefect("E2E leaking pipe");
        expect(await defect(d.id)).toMatchObject({ status: "REPORTED", ruleEligible: true, eligible: null });
        await api().post(`/defects/${d.id}/send`).set(as(admin)).send({}).expect(409); // assess first

        await api().post(`/defects/${d.id}/assess`).set(as(admin)).send({ eligible: true }).expect(200);
        await api().post(`/defects/${d.id}/send`).set(as(admin)).send({ targetDate: isoDay(-3) }).expect(400); // date in the past
        await api().post(`/defects/${d.id}/send`).set(as(admin)).send({}).expect(200);
        const sent = await defect(d.id);
        expect(sent).toMatchObject({ status: "SENT", vendorName: "Doha Power & Lighting W.L.L.", overdue: false });
        expect(sent.targetDate > isoDay(-1)).toBe(true); // today + the HIGH severity's days

        await api()
            .post(`/defects/${d.id}/inspections`)
            .set(as(admin))
            .send({ inspectedOn: isoDay(-1), attendees: ["E2E Office"], findings: "Joint leaking behind the wall", agreedAction: "RECTIFY", targetDate: isoDay(10) })
            .expect(201);
        await api().post(`/defects/${d.id}/rectify`).set(as(admin)).send({ note: "Joint replaced" }).expect(200);
        await api().post(`/defects/${d.id}/close`).set(as(admin)).send({}).expect(200);
        const closed = await defect(d.id);
        expect(closed).toMatchObject({ status: "CLOSED", inspections: [expect.objectContaining({ agreedAction: "RECTIFY" })] });
        await api().post(`/defects/${d.id}/reopen`).set(as(admin)).send({ reason: "Still wet", targetDate: isoDay(5) }).expect(409);
    });

    it("needs a reason to override the rule, and writes the override in the audit log", async () => {
        const d = await newDefect("E2E scratched door");
        const short = await api().post(`/defects/${d.id}/assess`).set(as(admin)).send({ eligible: false }).expect(400);
        expect(short.body.message).toContain("reason for the override");
        await api().post(`/defects/${d.id}/assess`).set(as(admin)).send({ eligible: false, reason: "Damage caused by the tenant's movers" }).expect(200);
        expect(await defect(d.id)).toMatchObject({ status: "NOT_ELIGIBLE", eligible: false, eligibilityOverridden: true });
        const row = await prisma.auditLog.findFirstOrThrow({ where: { entityId: d.id, action: "STATUS_CHANGE" }, select: { summary: true, unitIds: true } });
        expect(row.summary).toContain("override of the rule");
        expect(row.unitIds).toEqual([place.unitId]);
    });

    it("converts a not-eligible defect into ONE work order (a second convert → 409)", async () => {
        const id = temp.defectIds[1]; // the overridden one (NOT_ELIGIBLE)
        // A full work-order body, so it passes whatever the company's work-order settings require (the description is
        // always required; the defect page's Convert form fills it from the defect) — same as work-requests.e2e-spec.ts
        const category = await prisma.category.findFirstOrThrow({ where: { companyId: imsId, type: "WORK_ORDER", code: "REP" }, select: { id: true } });
        const body = {
            title: "E2E fix door",
            description: "Converted from the E2E defect (not eligible)",
            categoryId: category.id,
            priority: "MEDIUM",
            ...place,
            dueDate: isoDay(7),
            assigneeIds: [],
        };
        const res = await api().post(`/defects/${id}/convert`).set(as(admin)).send(body).expect(201);
        temp.workOrderIds.push(res.body.workOrderId);
        expect(await defect(id)).toMatchObject({ status: "CONVERTED", backCharge: false, workOrder: { id: res.body.workOrderId } });
        await api().post(`/defects/${id}/convert`).set(as(admin)).send(body).expect(409);
        // The work order can't be deleted while the defect points to it
        await api().delete(`/work-orders/${res.body.workOrderId}`).set(as(admin)).expect(409);
    });

    it("turns a work request under DLP into a defect once; the work-order convert is then refused", async () => {
        const wr = await api().post("/work-requests").set(as(admin)).send({ title: "E2E ceiling stain", description: "Brown stain on the ceiling", ...place }).expect(201);
        temp.requestIds.push(wr.body.id);
        const detail = await api().get(`/work-requests/${wr.body.id}`).set(as(admin)).expect(200);
        expect(detail.body.dlp).toMatchObject({ eligible: true });

        const what = { title: "E2E ceiling stain", description: "Brown stain on the ceiling after rain", severity: "MEDIUM", ...place };
        const res = await api().post(`/work-requests/${wr.body.id}/convert-to-defect`).set(as(admin)).send(what).expect(201);
        temp.defectIds.push(res.body.defectId);
        await api().post(`/work-requests/${wr.body.id}/convert-to-defect`).set(as(admin)).send(what).expect(409);
        await api().post(`/work-requests/${wr.body.id}/convert`).set(as(admin)).send({ title: "E2E", ...place, assigneeIds: [] }).expect(409);
        const after = await api().get(`/work-requests/${wr.body.id}`).set(as(admin)).expect(200);
        expect(after.body).toMatchObject({ status: "CONVERTED", defect: { id: res.body.defectId, status: "REPORTED" } });
    });

    it("technician: someone else's defect → 404; no defects.edit → 403; another company → 403", async () => {
        const id = temp.defectIds[0];
        await api().get(`/defects/${id}`).set(as(rajesh)).expect(404);
        const list = await api().get("/defects").set(as(rajesh)).expect(200);
        expect(list.body.map((d: { id: string }) => d.id)).not.toContain(id);
        await api().post(`/defects/${id}/rectify`).set(as(rajesh)).send({}).expect(403);
        await api().get("/defects").set(as(demo)).expect(403); // TNT-0002 has no Asset & Maintenance
    });

    it("refuses to close a period while defects are open, and to delete one with defects", async () => {
        // The defect from the request becomes eligible → claimed under this period, still open
        await api().post(`/defects/${temp.defectIds[2]}/assess`).set(as(admin)).send({ eligible: true }).expect(200);
        const res = await api().post(`/dlp-periods/${temp.periodId}/close`).set(as(admin)).send({}).expect(409);
        expect(res.body.message).toMatch(/still open/);
        await api().delete(`/dlp-periods/${temp.periodId}`).set(as(admin)).expect(409);
    });
});
