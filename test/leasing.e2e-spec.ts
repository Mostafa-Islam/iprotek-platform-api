/**
 * File: test/leasing.e2e-spec.ts
 * Purpose: End-to-end tests of Step 38 (Leasing & Contracts) against the SEEDED dev database (run `npx prisma db seed` first;
 *          Docker + .env needed). IMS has the "leasing" module from the seed; TNT-0002 doesn't.
 *          Temporary records (all removed at the end, by the ids this test created / found on its own unit):
 *          an EMPTY unit made through the API in Pearl Tower (so no seeded record is touched), 2 parties, 2 enquiries, their
 *          offers, the contracts, the Master Tenant made by the activation and its stays, a role + login limited to another
 *          building ("assigned"), a view-only role + login, a leasing CompanyModule row for TNT-0002 (removed FIRST), and the
 *          audit rows of those records. The Leasing setting switched for the four-eyes case is restored in `finally`.
 *          Covers: module guard (403) and another company (404), approval needed + four-eyes (403), an overlapping offer
 *          (409), activation before the start date (400), signing + activation → the Master Tenant with an open stay and the
 *          lease dates (through the core ResidentsService), an overlapping lease (409), terminate → moved out (stay closed),
 *          the unit delete guard (409, assertNoLeasing), the data scope (404 outside "assigned"), contract documents only with
 *          contract-documents.view (403 / null), and dashboard count = list count for one expiry band.
 *          Clean-up order: contracts → offers → enquiries → parties → the resident (its stays) → the unit → logins / roles.
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { hash } from "bcryptjs";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { removeInspections } from "./inspection-cleanup.js";
import { removeCards } from "./step44-cleanup.js";

const TZ = "Asia/Qatar";

// A plain date n days from today in Doha
const dohaDay = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + n * 86_400_000));

describe("Leasing & Contracts (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let demo: string;
    let assigned: string;
    let viewer: string;
    let imsId = "";
    let demoId = "";
    const stamp = Date.now().toString(36);
    const place = { buildingId: "", otherBuildingId: "", levelId: "", unitId: "", unitNumber: `E2E-L${stamp}`.slice(0, 30) };
    const temp = {
        partyIds: [] as string[],
        enquiryIds: [] as string[],
        offerIds: [] as string[],
        contractIds: [] as string[],
        roleIds: [] as string[],
        userIds: [] as string[],
        demoModuleId: "",
    };
    const party = { owner: "", tenant: "" };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });

    async function login(email: string, password: string) {
        const res = await api().post("/auth/login").send({ email, password }).expect(200);
        return res.body.accessToken as string;
    }

    // A login with its own role (removed at the end)
    async function tempLogin(name: string, scope: "all" | "assigned", permissions: string[], buildingIds: string[] = []) {
        const role = await prisma.role.create({ data: { companyId: imsId, name: `${name} ${stamp}`, scope, permissions } });
        temp.roleIds.push(role.id);
        const email = `e2e.${name.toLowerCase().replace(/\s+/g, ".")}.${stamp}@ims.qa`;
        const user = await prisma.user.create({
            data: { companyId: imsId, roleId: role.id, email, name: `${name} ${stamp}`, passwordHash: await hash("Leasing@123", 10), status: "ACTIVE", buildings: { connect: buildingIds.map((id) => ({ id })) } },
        });
        temp.userIds.push(user.id);
        return login(email, "Leasing@123");
    }

    // An enquiry + a draft offer on the test unit (start n days from today, 12 months)
    async function draftOffer(startIn: number) {
        const enquiry = await api()
            .post("/lease-enquiries")
            .set(as(admin))
            .send({ buildingId: place.buildingId, unitIds: [place.unitId], prospectName: `E2E Prospect ${stamp}`, prospectPhone: "+974 55009911", source: "WALK_IN" })
            .expect(201);
        temp.enquiryIds.push(enquiry.body.id);
        const offer = await api()
            .post("/lease-offers")
            .set(as(admin))
            .send({ enquiryId: enquiry.body.id, unitId: place.unitId, monthlyRent: 9000, paymentFrequency: "MONTHLY", chequeCount: 12, freeMonths: 0, startDate: dohaDay(startIn), termMonths: 12 })
            .expect(201);
        temp.offerIds.push(offer.body.id);
        return offer.body.id as string;
    }

    // A typed-in lease on the test unit (DRAFT)
    async function typedLease(startIn: number, expected = 201) {
        const res = await api()
            .post("/contracts")
            .set(as(admin))
            .send({
                kind: "TENANT_LEASE",
                ownerPartyId: party.owner,
                tenantPartyId: party.tenant,
                unitId: place.unitId,
                monthlyRent: 9000,
                paymentFrequency: "MONTHLY",
                chequeCount: 12,
                startDate: dohaDay(startIn),
                endDate: dohaDay(startIn + 364),
            })
            .expect(expected);
        if (res.body.id) temp.contractIds.push(res.body.id);
        return res;
    }

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);

        admin = await login("admin@ims.qa", "Admin@123");
        demo = await login("admin@demo.qa", "Admin@123");
        imsId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
        demoId = (await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0002" }, select: { id: true } })).id;

        // An EMPTY unit of our own in Pearl Tower (through the API — the same rules as the Units page)
        const pearl = await prisma.building.findFirstOrThrow({ where: { companyId: imsId, code: "BLD-001" }, select: { id: true } });
        place.buildingId = pearl.id;
        place.otherBuildingId = (await prisma.building.findFirstOrThrow({ where: { companyId: imsId, code: "BLD-002" }, select: { id: true } })).id;
        place.levelId = (await prisma.level.findFirstOrThrow({ where: { buildingId: pearl.id, code: "01" }, select: { id: true } })).id;
        await api().post("/units").set(as(admin)).send({ buildingId: pearl.id, units: [{ levelId: place.levelId, number: place.unitNumber, category: "UNIT", type: "apartment" }] }).expect(201);
        place.unitId = (await prisma.unit.findFirstOrThrow({ where: { buildingId: pearl.id, number: place.unitNumber }, select: { id: true } })).id;

        // Two parties: the landlord and a tenant (a person — becomes the Master Tenant on activation)
        const owner = await api().post("/lease-parties").set(as(admin)).send({ type: "INDIVIDUAL", name: `E2E Owner ${stamp}`, phone: "+974 55001199", idType: "QID", idNumber: "28800000001" }).expect(201);
        const tenant = await api()
            .post("/lease-parties")
            .set(as(admin))
            .send({ type: "INDIVIDUAL", name: `E2E Tenant ${stamp}`, phone: "+974 55002299", email: `e2e.tenant.${stamp}@example.qa`, idType: "QID", idNumber: "28800000002" })
            .expect(201);
        party.owner = owner.body.id;
        party.tenant = tenant.body.id;
        temp.partyIds.push(party.owner, party.tenant);

        // Logins: limited to another building (scope "assigned"), and a view-only one (no contract documents)
        assigned = await tempLogin("E2E Leasing Assigned", "assigned", ["leasing.view"], [place.otherBuildingId]);
        viewer = await tempLogin("E2E Leasing Viewer", "all", ["leasing.view", "leasing.export"]);
    });

    afterAll(async () => {
        try {
            // FIRST and on its own: TNT-0002 must stay without the module even if a later clean-up step fails
            if (temp.demoModuleId) await prisma.companyModule.deleteMany({ where: { id: temp.demoModuleId } });
        } finally {
            try {
                // Only what this test created, by id (contracts → contract units / events cascade; enquiries → viewings cascade)
                const residents = await prisma.resident.findMany({ where: { unitId: place.unitId }, select: { id: true } });
                const residentIds = residents.map((r) => r.id);
                const ids = [...temp.contractIds, ...temp.offerIds, ...temp.enquiryIds, ...temp.partyIds, ...residentIds, place.unitId];
                await prisma.auditLog.deleteMany({ where: { companyId: imsId, entityId: { in: ids } } });
                // Step 39: activation made a rent schedule (NoAction → before the contracts)
                await prisma.rentInstallment.deleteMany({ where: { contractId: { in: temp.contractIds } } });
                await prisma.contract.deleteMany({ where: { id: { in: temp.contractIds } } });
                await prisma.leaseOffer.deleteMany({ where: { id: { in: temp.offerIds } } });
                await prisma.leaseEnquiry.deleteMany({ where: { id: { in: temp.enquiryIds } } });
                await prisma.leaseParty.deleteMany({ where: { id: { in: temp.partyIds } } });
                // The resident before the unit (Resident → Unit is NoAction); its stays go with the unit (Cascade)
                await removeInspections(prisma, { unitIds: [place.unitId] });
                await removeCards(prisma, residentIds);
                await prisma.residentStay.deleteMany({ where: { unitId: place.unitId } });
                await prisma.resident.deleteMany({ where: { id: { in: residentIds } } });
                if (place.unitId) await prisma.unit.deleteMany({ where: { id: place.unitId } });
                await prisma.user.deleteMany({ where: { id: { in: temp.userIds } } });
                await prisma.role.deleteMany({ where: { id: { in: temp.roleIds } } });
            } finally {
                await app.close();
            }
        }
    });

    it("refuses a company without the module (403), and another company's records are not found (404)", async () => {
        const res = await api().get("/contracts").set(as(demo)).expect(403);
        expect(res.body.message).toMatch(/Leasing & Contracts/);

        // With a (temporary) module row, TNT-0002 reaches the services — IMS records stay invisible
        temp.demoModuleId = (await prisma.companyModule.create({ data: { companyId: demoId, module: "leasing", enabled: true, notes: "e2e" } })).id;
        await api().get(`/lease-parties/${party.owner}`).set(as(demo)).expect(404);
        await prisma.companyModule.deleteMany({ where: { id: temp.demoModuleId } });
        temp.demoModuleId = "";
    });

    it("needs an approver: four-eyes (403), then approved; an overlapping offer is refused (409)", async () => {
        // Far in the future, so it never meets the leases below
        const offerId = await draftOffer(400);
        const submitted = await api().post(`/lease-offers/${offerId}/submit`).set(as(admin)).expect(200);
        expect(submitted.body.status).toBe("PENDING_APPROVAL"); // the seeded setting: every offer needs an approver

        // The same user can't approve what they submitted
        const denied = await api().post(`/lease-offers/${offerId}/approve`).set(as(admin)).send({}).expect(403);
        expect(denied.body.message).toMatch(/another approver/);

        // Four-eyes off for a moment → approve
        const setting = (await api().get("/settings/leasing").set(as(admin)).expect(200)).body.value;
        try {
            await api().put("/settings/leasing").set(as(admin)).send({ ...setting, fourEyes: false }).expect(200);
            await api().post(`/lease-offers/${offerId}/approve`).set(as(admin)).send({ note: "e2e" }).expect(200);
        } finally {
            await api().put("/settings/leasing").set(as(admin)).send(setting).expect(200);
        }

        // Another offer for overlapping dates on the same unit → 409 when it is submitted (the first one holds the unit)
        const second = await draftOffer(450);
        const clash = await api().post(`/lease-offers/${second}/submit`).set(as(admin)).expect(409);
        expect(clash.body.message).toMatch(/has offer OFR-/);
    });

    // Before any resident lives there: the refusal comes from the leasing guard itself (enquiries + offers on the unit)
    it("keeps leasing records: the unit can't be deleted (409, assertNoLeasing)", async () => {
        const res = await api().delete(`/units/${place.unitId}`).set(as(admin)).expect(409);
        expect(res.body.message).toMatch(/leasing record\(s\) are linked here \(.*OFR-.*\) — they are kept as history/);
    });

    it("activates only from the start date; activation adds the Master Tenant with an open stay and the lease dates", async () => {
        // Starts in 5 days → signed, but activation is refused (400) — then cancelled so it frees the unit
        const early = await typedLease(5);
        await api().post(`/contracts/${early.body.id}/sign`).set(as(admin)).send({ signedOn: dohaDay(0) }).expect(200);
        const refused = await api().post(`/contracts/${early.body.id}/activate`).set(as(admin)).send({}).expect(400);
        expect(refused.body.message).toMatch(/starts on .* activate it on or after that day/);
        await api().post(`/contracts/${early.body.id}/cancel`).set(as(admin)).send({ reason: "E2E: started too late" }).expect(200);

        // Started 10 days ago → sign → activate (move-in today)
        const lease = await typedLease(-10);
        await api().post(`/contracts/${lease.body.id}/sign`).set(as(admin)).send({ signedOn: dohaDay(-12), registrationNumber: `E2E-${stamp}`, registrationDate: dohaDay(-11) }).expect(200);
        const activated = await api().post(`/contracts/${lease.body.id}/activate`).set(as(admin)).send({ moveInDate: dohaDay(0) }).expect(200);
        expect(activated.body.warnings).toEqual([]);

        const resident = await prisma.resident.findUniqueOrThrow({ where: { id: activated.body.residentId }, include: { stays: true } });
        expect(resident).toMatchObject({ unitId: place.unitId, type: "master_tenant", status: "ACTIVE", name: `E2E Tenant ${stamp}` });
        expect(resident.leaseStart?.toISOString().slice(0, 10)).toBe(dohaDay(-10));
        expect(resident.leaseEnd?.toISOString().slice(0, 10)).toBe(dohaDay(354));
        expect(resident.stays.filter((s) => s.movedOutOn === null)).toHaveLength(1);

        // A second lease overlapping it → 409 naming the first one
        const clash = await typedLease(100, 409);
        expect(clash.body.message).toMatch(/already has lease LSE-/);

        // The page data: ACTIVE, the Master Tenant linked, no warning
        const page = await api().get(`/contracts/${lease.body.id}`).set(as(admin)).expect(200);
        expect(page.body).toMatchObject({ status: "ACTIVE", residentWarning: null, resident: { id: resident.id } });
    });

    it("applies the data scope and keeps contract documents for contract-documents.view", async () => {
        const leaseId = temp.contractIds[temp.contractIds.length - 1];
        // Assigned to another building → not found, not listed
        await api().get(`/contracts/${leaseId}`).set(as(assigned)).expect(404);
        const list = await api().get("/contracts").set(as(assigned)).expect(200);
        expect((list.body as { id: string }[]).some((c) => c.id === leaseId)).toBe(false);

        // View-only (no contract-documents.view): the contract without its documents; the document route → 403
        const page = await api().get(`/contracts/${leaseId}`).set(as(viewer)).expect(200);
        expect(page.body.documents).toBeNull();
        await api().get(`/contracts/${leaseId}/documents`).set(as(viewer)).expect(403);
    });

    it("shows on the dashboard the same count as the list for one expiry band", async () => {
        const dashboard = await api().get("/leasing-dashboard").set(as(admin)).expect(200);
        const list = await api().get("/contracts").query({ expiring: "60" }).set(as(admin)).expect(200);
        expect(dashboard.body.expiring.counts.d60).toBe((list.body as unknown[]).length);
        expect(dashboard.body.expiring.counts.d60).toBeGreaterThan(0); // the seeded lease ending in 45 days
    });

    it("terminates: the Master Tenant moves out (stay closed) and the answer says so", async () => {
        const leaseId = temp.contractIds[temp.contractIds.length - 1];
        const res = await api().post(`/contracts/${leaseId}/terminate`).set(as(admin)).send({ endedOn: dohaDay(0), reason: "E2E: tenant left early" }).expect(200);
        expect(res.body.movedOut).toBe(true);
        const resident = await prisma.resident.findFirstOrThrow({ where: { unitId: place.unitId }, include: { stays: true } });
        expect(resident.status).toBe("INACTIVE");
        expect(resident.stays.every((s) => s.movedOutOn !== null)).toBe(true);

        // The contract now TERMINATED; the audit row has the unit as place
        const row = await prisma.auditLog.findFirstOrThrow({ where: { companyId: imsId, entityId: leaseId, action: "STATUS_CHANGE" }, orderBy: { createdAt: "desc" } });
        expect(row.unitIds).toContain(place.unitId);
    });
});
