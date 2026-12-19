/**
 * File: test/rent.e2e-spec.ts
 * Purpose: End-to-end tests of Step 39 (rent schedule, payments, cheques, deposits) against the SEEDED dev database (run
 *          `npx prisma db seed` first; Docker + .env needed). IMS has the "leasing" module; TNT-0002 doesn't.
 *          Temporary records (all removed at the end, by the ids this test created / found on its own units): 2 EMPTY units
 *          made through the API in Pearl Tower, 3 parties, an enquiry + offer, 4 contracts with their money, the Master
 *          Tenants made by the activations (and their stays), 3 roles + logins, a leasing CompanyModule row for TNT-0002
 *          (removed FIRST), and the audit rows of those records. Switched settings are restored in `finally`.
 *          Covers: 403 without the module / without rent.*, the data scope (404), cheques + deposit on a signed lease, the
 *          schedule on activation, allocation oldest first, void, cheque cleared → paid → bounced → due again, dashboard =
 *          list, booking deposit → security deposit, termination (later rent cancelled), settlement (never more than held 400,
 *          four-eyes 403), a renewal taking over the deposit with a top-up due, money keeps a contract (409), and the money
 *          lines of the timeline only with rent.view.
 *          Clean-up order: payments → cheques → installments → deposits → contracts → offers → enquiries → parties →
 *          residents → units → logins / roles.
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

describe("Rent, cheques and deposits (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let demo: string;
    let approver: string; // a second user with every leasing / rent permission (four-eyes)
    let assigned: string; // rent.view, limited to another building
    let viewer: string; // leasing.view only: no rent.*
    let imsId = "";
    let demoId = "";
    const stamp = Date.now().toString(36);
    const building = { id: "", otherId: "", levelId: "" };
    const units = [
        { id: "", number: `E2E-R1${stamp}`.slice(0, 30) },
        { id: "", number: `E2E-R2${stamp}`.slice(0, 30) },
    ];
    const party = { owner: "", tenant: "", tenant2: "" };
    const temp = { contractIds: [] as string[], offerIds: [] as string[], enquiryIds: [] as string[], partyIds: [] as string[], roleIds: [] as string[], userIds: [] as string[], demoModuleId: "" };
    let leaseId = ""; // the main lease (unit 1), shared by the tests below

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const post = (path: string, body: object, expected: number, token = admin) => api().post(path).set(as(token)).send(body).expect(expected);
    const money = async (contractId: string) => (await api().get(`/rent/contracts/${contractId}`).set(as(admin)).expect(200)).body;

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
            data: { companyId: imsId, roleId: role.id, email, name: `${name} ${stamp}`, passwordHash: await hash("Rent@1234", 10), status: "ACTIVE", buildings: { connect: buildingIds.map((id) => ({ id })) } },
        });
        temp.userIds.push(user.id);
        return login(email, "Rent@1234");
    }

    async function addParty(name: string, idNumber: string) {
        const res = await post("/lease-parties", { type: "INDIVIDUAL", name: `${name} ${stamp}`, phone: "+974 55003399", idType: "QID", idNumber }, 201);
        temp.partyIds.push(res.body.id);
        return res.body.id as string;
    }

    // A typed-in lease, QAR 9,000 monthly (DRAFT → SIGNED)
    async function signedLease(unitId: string, tenantPartyId: string, startIn: number, endIn: number) {
        const res = await post(
            "/contracts",
            { kind: "TENANT_LEASE", ownerPartyId: party.owner, tenantPartyId, unitId, monthlyRent: 9000, paymentFrequency: "MONTHLY", chequeCount: 12, depositAmount: 9000, startDate: dohaDay(startIn), endDate: dohaDay(endIn) },
            201,
        );
        temp.contractIds.push(res.body.id);
        await post(`/contracts/${res.body.id}/sign`, { signedOn: dohaDay(0) }, 200);
        return res.body.id as string;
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

        // Two EMPTY units of our own in Pearl Tower
        building.id = (await prisma.building.findFirstOrThrow({ where: { companyId: imsId, code: "BLD-001" }, select: { id: true } })).id;
        building.otherId = (await prisma.building.findFirstOrThrow({ where: { companyId: imsId, code: "BLD-002" }, select: { id: true } })).id;
        building.levelId = (await prisma.level.findFirstOrThrow({ where: { buildingId: building.id, code: "01" }, select: { id: true } })).id;
        await post("/units", { buildingId: building.id, units: units.map((u) => ({ levelId: building.levelId, number: u.number, category: "UNIT", type: "apartment" })) }, 201);
        for (const u of units) u.id = (await prisma.unit.findFirstOrThrow({ where: { buildingId: building.id, number: u.number }, select: { id: true } })).id;

        party.owner = await addParty("E2E Rent Owner", "28800000011");
        party.tenant = await addParty("E2E Rent Tenant", "28800000012");
        party.tenant2 = await addParty("E2E Rent Tenant Two", "28800000013");

        approver = await tempLogin("E2E Rent Approver", "all", ["leasing.view", "rent.view", "rent.create", "rent.edit", "rent.approve"]);
        assigned = await tempLogin("E2E Rent Assigned", "assigned", ["leasing.view", "rent.view"], [building.otherId]);
        viewer = await tempLogin("E2E Rent Viewer", "all", ["leasing.view"]);
    });

    afterAll(async () => {
        try {
            // FIRST and on its own: TNT-0002 must stay without the module even if a later clean-up step fails
            if (temp.demoModuleId) await prisma.companyModule.deleteMany({ where: { id: temp.demoModuleId } });
        } finally {
            try {
                const contractId = { in: temp.contractIds };
                const unitId = { in: units.map((u) => u.id).filter(Boolean) };
                const ofDeposit = { OR: [{ contractId }, { offerId: { in: temp.offerIds } }] };
                const idOf = (rows: { id: string }[]) => rows.map((r) => r.id);
                const residentIds = idOf(await prisma.resident.findMany({ where: { unitId }, select: { id: true } }));
                const moneyIds = [
                    ...idOf(await prisma.rentPayment.findMany({ where: { contractId }, select: { id: true } })),
                    ...idOf(await prisma.rentCheque.findMany({ where: { contractId }, select: { id: true } })),
                    ...idOf(await prisma.deposit.findMany({ where: ofDeposit, select: { id: true } })),
                ];
                await prisma.auditLog.deleteMany({ where: { companyId: imsId, entityId: { in: [...temp.contractIds, ...temp.offerIds, ...temp.enquiryIds, ...temp.partyIds, ...residentIds, ...moneyIds, ...unitId.in] } } });
                // Money first (NoAction): allocations / receipts / entries / settlements go with their parents
                await prisma.rentPayment.deleteMany({ where: { contractId } });
                await prisma.rentCheque.deleteMany({ where: { contractId } });
                await prisma.rentInstallment.deleteMany({ where: { contractId } });
                await prisma.deposit.deleteMany({ where: ofDeposit });
                await prisma.contract.deleteMany({ where: { id: contractId } });
                await prisma.leaseOffer.deleteMany({ where: { id: { in: temp.offerIds } } });
                await prisma.leaseEnquiry.deleteMany({ where: { id: { in: temp.enquiryIds } } });
                await prisma.leaseParty.deleteMany({ where: { id: { in: temp.partyIds } } });
                await removeInspections(prisma, { unitIds: unitId.in });
                await removeCards(prisma, residentIds);
                await prisma.residentStay.deleteMany({ where: { unitId } });
                await prisma.resident.deleteMany({ where: { id: { in: residentIds } } });
                await prisma.unit.deleteMany({ where: { id: unitId } });
                await prisma.user.deleteMany({ where: { id: { in: temp.userIds } } });
                await prisma.role.deleteMany({ where: { id: { in: temp.roleIds } } });
            } finally {
                await app.close();
            }
        }
    });

    it("needs the module (403) and the rent permissions (403)", async () => {
        const res = await api().get("/rent").set(as(demo)).expect(403);
        expect(res.body.message).toMatch(/Leasing & Contracts/);
        for (const path of ["/rent", "/rent-cheques", "/lease-deposits"]) await api().get(path).set(as(viewer)).expect(403);
        await api().get(`/rent-reports/arrears-aging?from=${dohaDay(-30)}&to=${dohaDay(0)}`).set(as(viewer)).expect(403);
    });

    it("takes a deposit and cheques on a signed lease; the activation makes the schedule and links them", async () => {
        leaseId = await signedLease(units[0].id, party.tenant, -70, 294);
        const before = await money(leaseId);
        expect(before.installments).toEqual([]);
        expect(before.preview).toHaveLength(12);
        expect(before.deposit).toMatchObject({ heldAmount: 0, topUpDue: 9000 });

        await post(`/lease-deposits/contracts/${leaseId}`, { receivedOn: dohaDay(-1), amount: 9000, method: "BANK_TRANSFER", reference: "E2E" }, 201);
        await post(`/lease-deposits/contracts/${leaseId}`, { receivedOn: dohaDay(-1), amount: 1, method: "CASH" }, 400); // already held in full

        // Cheque for installment 3 (already due) — can't go to the bank before the lease starts in the system
        const cheque = { receivedOn: dohaDay(-1), bankName: "QNB", drawerName: "E2E Tenant", cheques: [{ chequeNumber: `A${stamp}`, amount: 9000, chequeDate: dohaDay(-9), installmentNumber: 3 }] };
        await post(`/rent-cheques/contracts/${leaseId}`, cheque, 201);
        await post(`/rent-cheques/contracts/${leaseId}`, cheque, 409); // the same cheque twice
        const chequeId = (await money(leaseId)).cheques[0].id;
        const early = await post(`/rent-cheques/${chequeId}/deposit`, { depositedOn: dohaDay(0) }, 409);
        expect(early.body.message).toMatch(/activate the lease/);

        await post(`/contracts/${leaseId}/activate`, { moveInDate: dohaDay(-70) }, 200);
        const after = await money(leaseId);
        expect(after.installments).toHaveLength(12);
        expect(after.installments[0]).toMatchObject({ number: 1, amount: 9000, balance: 9000, status: "DUE", overdue: true, bucket: "61-90" });
        expect(after.cheques[0]).toMatchObject({ installmentNumber: 3, scheduled: true });
        await post(`/rent/contracts/${leaseId}/schedule`, {}, 409); // once only
    });

    it("pays the oldest first with a receipt; a void makes it due again", async () => {
        const paid = await post(`/rent/contracts/${leaseId}/payments`, { receivedOn: dohaDay(0), amount: 12000, method: "CASH" }, 201);
        expect(paid.body.receiptCode).toMatch(/^RCPT-\d{6}$/);
        const statuses = async () => (await money(leaseId)).installments.slice(0, 3).map((i: { status: string; paid: number }) => `${i.status} ${i.paid}`);
        expect(await statuses()).toEqual(["PAID 9000", "PART_PAID 3000", "DUE 0"]);

        const receipt = await api().get(`/rent/receipts/${paid.body.receiptId}`).set(as(admin)).expect(200);
        expect(receipt.body).toMatchObject({ amount: 12000, amountInWords: "Twelve thousand Qatari riyals only", voided: false });

        // Only what is owed; a split must add up
        await post(`/rent/contracts/${leaseId}/payments`, { receivedOn: dohaDay(0), amount: 999999, method: "CASH" }, 400);

        await post(`/rent/payments/${paid.body.id}/void`, { reason: "short" }, 400);
        await post(`/rent/payments/${paid.body.id}/void`, { reason: "E2E: typed on the wrong lease" }, 200);
        expect(await statuses()).toEqual(["DUE 0", "DUE 0", "DUE 0"]);
        await post(`/rent/payments/${paid.body.id}/void`, { reason: "E2E: typed on the wrong lease" }, 409);
    });

    it("a cleared cheque pays its installment; bounced → due again", async () => {
        const chequeId = (await money(leaseId)).cheques[0].id;
        const third = async () => (await money(leaseId)).installments[2];
        await post(`/rent-cheques/${chequeId}/clear`, { clearedOn: dohaDay(0) }, 409); // not at the bank yet
        await post(`/rent-cheques/${chequeId}/deposit`, { depositedOn: dohaDay(0) }, 200);
        const cleared = await post(`/rent-cheques/${chequeId}/clear`, { clearedOn: dohaDay(0) }, 200);
        expect(cleared.body).toMatchObject({ credit: 0 });
        expect(await third()).toMatchObject({ status: "PAID", balance: 0 });

        await post(`/rent-cheques/${chequeId}/bounce`, { bouncedOn: dohaDay(0), reason: "Insufficient funds", bankCharge: 150 }, 200);
        expect(await third()).toMatchObject({ status: "DUE", balance: 9000 });
        const bounced = await api().get("/rent-cheques?view=bounced").set(as(admin)).expect(200);
        expect((bounced.body as { id: string }[]).some((c) => c.id === chequeId)).toBe(true);
    });

    it("applies the data scope, and the dashboard says the same as the lists", async () => {
        await api().get(`/rent/contracts/${leaseId}`).set(as(assigned)).expect(404);
        const scoped = await api().get("/rent").set(as(assigned)).expect(200);
        expect((scoped.body.rows as { contractId: string }[]).some((r) => r.contractId === leaseId)).toBe(false);

        const dashboard = (await api().get("/leasing-dashboard").set(as(admin)).expect(200)).body;
        const overdue = (await api().get("/rent?view=overdue").set(as(admin)).expect(200)).body.totals;
        expect(dashboard.overdueRent).toMatchObject({ count: overdue.count, total: overdue.balance });
        for (const [section, view] of [["chequesToDeposit", "to-deposit"], ["bouncedCheques", "bounced"]] as const) {
            const list = await api().get(`/rent-cheques?view=${view}`).set(as(admin)).expect(200);
            expect(dashboard[section].count).toBe((list.body as unknown[]).length);
        }
        // Without rent.view: no money sections, no money lines in the timeline
        expect((await api().get("/leasing-dashboard").set(as(viewer)).expect(200)).body.overdueRent).toBeUndefined();
        const types = async (token: string) => ((await api().get(`/contracts/${leaseId}`).set(as(token)).expect(200)).body.events as { type: string }[]).map((e) => e.type);
        expect(await types(admin)).toContain("RENT");
        expect(await types(viewer)).not.toContain("RENT");
    });

    it("moves a booking deposit from the offer to the lease made from it; a lease with money isn't deleted", async () => {
        const enquiry = await post("/lease-enquiries", { buildingId: building.id, unitIds: [units[0].id], prospectName: `E2E Prospect ${stamp}`, prospectPhone: "+974 55009922", source: "WALK_IN" }, 201);
        temp.enquiryIds.push(enquiry.body.id);
        const offer = await post("/lease-offers", { enquiryId: enquiry.body.id, unitId: units[0].id, monthlyRent: 9500, paymentFrequency: "MONTHLY", chequeCount: 12, depositAmount: 9500, freeMonths: 0, startDate: dohaDay(400), termMonths: 12 }, 201);
        const offerId = offer.body.id as string;
        temp.offerIds.push(offerId);
        const booking = { receivedOn: dohaDay(0), amount: 2000, method: "CASH" };
        await post(`/lease-deposits/offers/${offerId}`, booking, 409); // not accepted yet

        // Four-eyes off for a moment → submit, approve, accept
        const setting = (await api().get("/settings/leasing").set(as(admin)).expect(200)).body.value;
        try {
            await api().put("/settings/leasing").set(as(admin)).send({ ...setting, fourEyes: false }).expect(200);
            await post(`/lease-offers/${offerId}/submit`, {}, 200);
            await post(`/lease-offers/${offerId}/approve`, {}, 200);
        } finally {
            await api().put("/settings/leasing").set(as(admin)).send(setting).expect(200);
        }
        await post(`/lease-offers/${offerId}/accept`, {}, 200);
        await post(`/lease-deposits/offers/${offerId}`, booking, 201);

        const contract = await post("/contracts", { kind: "TENANT_LEASE", offerId, ownerPartyId: party.owner, tenantPartyId: party.tenant2 }, 201);
        temp.contractIds.push(contract.body.id);
        const deposit = (await money(contract.body.id)).deposit;
        expect(deposit).toMatchObject({ heldAmount: 2000, agreed: 9500 });
        expect(deposit.entries[0]).toMatchObject({ type: "MOVED_IN", relatedCode: expect.stringMatching(/^OFR-/) });

        // Cancelled → the deposit waits for a refund, and the contract is kept
        await post(`/contracts/${contract.body.id}/cancel`, { reason: "E2E: prospect changed their mind" }, 200);
        const waiting = await api().get("/lease-deposits?view=to-refund").set(as(admin)).expect(200);
        expect((waiting.body as { contract: { id: string } | null }[]).some((x) => x.contract?.id === contract.body.id)).toBe(true);
        await api().delete(`/contracts/${contract.body.id}`).set(as(admin)).expect(409);
    });

    it("the end cancels later rent; the deposit is settled with four-eyes and never above what is held", async () => {
        const ended = await post(`/contracts/${leaseId}/terminate`, { endedOn: dohaDay(0), reason: "E2E: tenant left early" }, 200);
        expect(ended.body.message).toMatch(/later rent installment\(s\) cancelled/);
        const view = await money(leaseId);
        expect(view.installments.at(-1)).toMatchObject({ status: "CANCELLED", balance: 0 });
        expect(view.deposit).toMatchObject({ canSettle: true, rentOwed: 27000 }); // 3 installments were due

        const ask = (deductions: object[], expected: number) => post(`/lease-deposits/${view.deposit.id}/settlement`, { deductions }, expected);
        await ask([{ kind: "DAMAGE", amount: 9001, reason: "Too much" }], 400);
        const asked = await ask([{ kind: "UNPAID_RENT", amount: 7000, reason: "Oldest month" }, { kind: "DAMAGE", amount: 500, reason: "Broken door" }], 201);
        await ask([], 409); // one at a time

        const denied = await post(`/lease-deposits/settlements/${asked.body.id}/approve`, {}, 403);
        expect(denied.body.message).toMatch(/another approver/);
        await post(`/lease-deposits/settlements/${asked.body.id}/pay-out`, { refundedOn: dohaDay(0), method: "CASH" }, 409); // not approved
        await post(`/lease-deposits/settlements/${asked.body.id}/approve`, { note: "e2e" }, 200, approver);
        await post(`/lease-deposits/settlements/${asked.body.id}/pay-out`, { refundedOn: dohaDay(0), method: "BANK_TRANSFER", reference: "E2E-REF" }, 200);

        const after = await money(leaseId);
        expect(after.deposit).toMatchObject({ status: "SETTLED", heldAmount: 0 });
        expect(after.deposit.settlements[0]).toMatchObject({ status: "REFUNDED", refundAmount: 1500 });
        expect(after.installments[0]).toMatchObject({ status: "PART_PAID", paid: 7000 });
        // The audit row carries the unit as place
        const row = await prisma.auditLog.findFirstOrThrow({ where: { companyId: imsId, entityId: view.deposit.id, action: "STATUS_CHANGE" }, orderBy: { createdAt: "desc" } });
        expect(row.unitIds).toContain(units[0].id);
    });

    it("a renewal takes over the deposit; a higher one shows a top-up due", async () => {
        // A lease that ended yesterday, renewed from today
        const oldId = await signedLease(units[1].id, party.tenant2, -365, -1);
        await post(`/contracts/${oldId}/activate`, { moveInDate: dohaDay(-365) }, 200);
        await post(`/lease-deposits/contracts/${oldId}`, { receivedOn: dohaDay(-1), amount: 9000, method: "CASH" }, 201);

        const renewal = await post(`/contracts/${oldId}/renew`, { termMonths: 12, monthlyRent: 10000 }, 201);
        const newId = renewal.body.id as string;
        temp.contractIds.push(newId);
        await api().patch(`/contracts/${newId}`).set(as(admin)).send({ depositAmount: 10000 }).expect(200);
        await post(`/contracts/${newId}/sign`, { signedOn: dohaDay(0) }, 200);
        expect((await money(newId)).deposit).toMatchObject({ heldAmount: 0, carriedOver: 9000, topUpDue: 1000 });

        await post(`/contracts/${newId}/activate`, { moveInDate: dohaDay(0) }, 200);
        expect((await money(newId)).deposit).toMatchObject({ heldAmount: 9000, carriedOver: 0, topUpDue: 1000 });
        expect((await money(oldId)).deposit).toMatchObject({ status: "MOVED", heldAmount: 0 });
        expect((await money(oldId)).totals.balance).toBe(108000); // the old rent stays on the old lease
    });

    it("gives the same numbers in the report and exports it with an audit row", async () => {
        const filter = `from=${dohaDay(-30)}&to=${dohaDay(0)}`;
        const report = await api().get(`/rent-reports/arrears-aging?${filter}`).set(as(admin)).expect(200);
        const list = (await api().get("/rent?view=overdue").set(as(admin)).expect(200)).body.totals;
        expect(report.body.kpis[0].value).toBe(list.balance);
        for (const key of ["rent-collection", "cheque-register", "deposits-held"]) await api().get(`/rent-reports/${key}?${filter}`).set(as(admin)).expect(200);

        const since = new Date();
        await api().get(`/rent-reports/rent-collection/export?${filter}`).set(as(admin)).expect(200);
        const row = await prisma.auditLog.findFirstOrThrow({ where: { companyId: imsId, action: "EXPORT", entityCode: "rent-collection", createdAt: { gte: new Date(since.getTime() - 1000) } }, orderBy: { createdAt: "desc" } });
        await prisma.auditLog.delete({ where: { id: row.id } });
    });

    it("another company never sees these records (404)", async () => {
        temp.demoModuleId = (await prisma.companyModule.create({ data: { companyId: demoId, module: "leasing", enabled: true, notes: "e2e" } })).id;
        await api().get(`/rent/contracts/${leaseId}`).set(as(demo)).expect(404);
        expect((await api().get("/rent").set(as(demo)).expect(200)).body.rows).toEqual([]);
        await prisma.companyModule.deleteMany({ where: { id: temp.demoModuleId } });
        temp.demoModuleId = "";
    });
});
