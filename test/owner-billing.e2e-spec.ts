/**
 * File: test/owner-billing.e2e-spec.ts
 * Purpose: End-to-end tests of Step 40 (arrears restriction, owner invoices, remittances, commissions) against the SEEDED dev
 *          database (run `npx prisma db seed` first; Docker + .env needed). IMS has the "leasing" + "facilities" modules;
 *          TNT-0002 has neither.
 *          Temporary records (all removed at the end, by the ids this test created / found on its own building): an EMPTY
 *          building with one unit (so the seeded agreements aren't touched), 3 parties (owner, tenant, agent), a management
 *          agreement, a lease with its money, the Master Tenant made by the activation (and the stay), 3 roles + logins, and
 *          the audit rows of those records.
 *          Covers: 403 without the module / permission, 404 outside the scope, activation with old rent → unit blocked
 *          (ARREARS, not removable by hand), rent paid → block cleared, cheque bounced → block back, a MANUAL block stays,
 *          commission four-eyes, invoice generated once, figures (fee + owner-paid commission), issue, remittance with the
 *          deduction (once), a payment voided later is flagged, dashboard = lists, the 3 reports.
 *          Clean-up order: owner payments → remittances → lines → commissions → invoices → rent → contracts → parties →
 *          residents → building → logins / roles.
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

const TZ = "Asia/Qatar";

// A plain date n days from today in Doha
const dohaDay = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + n * 86_400_000));

// Last month in Doha, "YYYY-MM" — its period is over
function lastMonth(): string {
    const [y, m] = dohaDay(0).split("-").map(Number);
    return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

describe("Owner billing, commissions and the arrears restriction (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let admin: string; // tokens
    let demo: string;
    let approver: string; // a second user with every owner-billing permission (four-eyes)
    let assigned: string; // owner-billing.view, limited to another building
    let viewer: string; // leasing.view only
    let imsId = "";
    const stamp = Date.now().toString(36);
    const month = lastMonth();
    const place = { buildingId: "", unitId: "", otherBuildingId: "" };
    const party = { owner: "", tenant: "", agent: "" };
    const temp = { contractIds: [] as string[], partyIds: [] as string[], roleIds: [] as string[], userIds: [] as string[], blockIds: [] as string[] };
    const ids = { agreement: "", lease: "", commission: "", invoice: "", cheque: "", payment: "" };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const get = async (path: string, token = admin) => (await api().get(path).set(as(token)).expect(200)).body;
    const post = (path: string, body: object, expected: number, token = admin) => api().post(path).set(as(token)).send(body).expect(expected);

    // Who blocks our unit: ["ARREARS"], ["MANUAL"]…
    const blocks = async () => ((await get("/facility-unit-blocks")) as { unitId: string; source: string }[]).filter((b) => b.unitId === place.unitId).map((b) => b.source).sort();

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
            data: { companyId: imsId, roleId: role.id, email, name: `${name} ${stamp}`, passwordHash: await hash("Owner@1234", 10), status: "ACTIVE", buildings: { connect: buildingIds.map((id) => ({ id })) } },
        });
        temp.userIds.push(user.id);
        return login(email, "Owner@1234");
    }

    async function addParty(name: string, idNumber: string, isAgent = false) {
        const res = await post("/lease-parties", { type: "INDIVIDUAL", name: `${name} ${stamp}`, phone: "+974 55003388", idType: "QID", idNumber, isAgent }, 201);
        temp.partyIds.push(res.body.id);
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
        place.otherBuildingId = (await prisma.building.findFirstOrThrow({ where: { companyId: imsId, code: "BLD-002" }, select: { id: true } })).id;

        // Our own building: level 01, one empty unit
        const building = await prisma.building.create({ data: { companyId: imsId, code: `E2E-${stamp}`, name: `E2E Owner Tower ${stamp}`, type: "residential" }, select: { id: true } });
        place.buildingId = building.id;
        const level = await prisma.level.create({ data: { companyId: imsId, buildingId: building.id, code: "01", name: "Level 1", sortOrder: 1 }, select: { id: true } });
        place.unitId = (await prisma.unit.create({ data: { companyId: imsId, buildingId: building.id, levelId: level.id, number: `E2E-O1${stamp}`, category: "UNIT", type: "apartment" }, select: { id: true } })).id;

        party.owner = await addParty("E2E Owner", "28800000021");
        party.tenant = await addParty("E2E Owner Tenant", "28800000022");
        party.agent = await addParty("E2E Agent", "28800000023", true);

        approver = await tempLogin("E2E Owner Approver", "all", ["leasing.view", "owner-billing.view", "owner-billing.create", "owner-billing.edit", "owner-billing.approve"]);
        assigned = await tempLogin("E2E Owner Assigned", "assigned", ["leasing.view", "owner-billing.view"], [place.otherBuildingId]);
        viewer = await tempLogin("E2E Owner Viewer", "all", ["leasing.view", "reports.view"]);
    });

    afterAll(async () => {
        try {
            const contractId = { in: temp.contractIds };
            const invoices = await prisma.ownerInvoice.findMany({ where: { agreementId: contractId }, select: { id: true } });
            const invoiceId = { in: invoices.map((i) => i.id) };
            const idOf = (rows: { id: string }[]) => rows.map((r) => r.id);
            const residentIds = place.unitId ? idOf(await prisma.resident.findMany({ where: { unitId: place.unitId }, select: { id: true } })) : [];
            const moneyIds = [
                ...invoiceId.in,
                ...idOf(await prisma.commission.findMany({ where: { contractId }, select: { id: true } })),
                ...idOf(await prisma.rentPayment.findMany({ where: { contractId }, select: { id: true } })),
                ...idOf(await prisma.rentCheque.findMany({ where: { contractId }, select: { id: true } })),
            ];
            await prisma.auditLog.deleteMany({ where: { companyId: imsId, entityId: { in: [...temp.contractIds, ...temp.partyIds, ...temp.blockIds, ...residentIds, ...moneyIds, place.unitId, place.buildingId] } } });
            // Money first (NoAction); receipts go with their payments
            await prisma.ownerInvoicePayment.deleteMany({ where: { invoiceId } });
            await prisma.ownerRemittance.deleteMany({ where: { invoiceId } });
            await prisma.ownerInvoiceLine.deleteMany({ where: { invoiceId } });
            await prisma.commission.deleteMany({ where: { contractId } });
            await prisma.ownerInvoice.deleteMany({ where: { id: invoiceId } });
            await prisma.rentPayment.deleteMany({ where: { contractId } });
            await prisma.rentCheque.deleteMany({ where: { contractId } });
            await prisma.rentInstallment.deleteMany({ where: { contractId } });
            await prisma.contract.deleteMany({ where: { id: contractId } });
            await prisma.leaseParty.deleteMany({ where: { id: { in: temp.partyIds } } });
            if (place.unitId) await removeInspections(prisma, { unitIds: [place.unitId] });
            if (place.unitId) await prisma.residentStay.deleteMany({ where: { unitId: place.unitId } });
            await prisma.resident.deleteMany({ where: { id: { in: residentIds } } });
            if (place.buildingId) await prisma.building.deleteMany({ where: { id: place.buildingId } }); // level, unit and its restrictions cascade
            await prisma.user.deleteMany({ where: { id: { in: temp.userIds } } });
            await prisma.role.deleteMany({ where: { id: { in: temp.roleIds } } });
        } finally {
            await app.close();
        }
    });

    it("needs the module (403) and the owner-billing permissions (403)", async () => {
        const res = await api().get("/owner-invoices").set(as(demo)).expect(403);
        expect(res.body.message).toMatch(/Leasing & Contracts/);
        for (const path of ["/owner-invoices", "/owner-statements", "/commissions"]) await api().get(path).set(as(viewer)).expect(403);
        await api().get(`/owner-reports/commissions?from=${dohaDay(-30)}&to=${dohaDay(0)}`).set(as(viewer)).expect(403);
        await post("/owner-invoices/generate", { month }, 403, assigned);
    });

    it("activating a lease with old rent blocks the unit and makes the agent's commission", async () => {
        // Whole building, 10 % of the rent collected, monthly
        const agreement = await post(
            "/contracts",
            { kind: "MANAGEMENT", ownerPartyId: party.owner, buildingId: place.buildingId, unitIds: [], startDate: dohaDay(-100), endDate: dohaDay(600), feeType: "PERCENT", feeValue: 10, paymentFrequency: "MONTHLY", services: ["LEASING", "RENT_COLLECTION"] },
            201,
        );
        ids.agreement = agreement.body.id;
        temp.contractIds.push(ids.agreement);
        await post(`/contracts/${ids.agreement}/sign`, { signedOn: dohaDay(0) }, 200);
        await post(`/contracts/${ids.agreement}/activate`, {}, 200);

        const body = { kind: "TENANT_LEASE", ownerPartyId: party.owner, tenantPartyId: party.tenant, unitId: place.unitId, monthlyRent: 9000, paymentFrequency: "MONTHLY", chequeCount: 12, depositAmount: 9000, startDate: dohaDay(-70), endDate: dohaDay(294) };
        await post("/contracts", { ...body, agentPartyId: party.tenant }, 400); // not marked as an agent
        const lease = await post("/contracts", { ...body, agentPartyId: party.agent, commissionBasis: "MONTHS_OF_RENT", commissionValue: 0.5, commissionPayer: "OWNER" }, 201);
        ids.lease = lease.body.id;
        temp.contractIds.push(ids.lease);
        await post(`/contracts/${ids.lease}/sign`, { signedOn: dohaDay(0) }, 200);
        expect(await blocks()).toEqual([]);
        await post(`/contracts/${ids.lease}/activate`, { moveInDate: dohaDay(-70) }, 200);

        // Two installments are more than 30 days late
        expect(await blocks()).toEqual(["ARREARS"]);
        const row = ((await get("/facility-unit-blocks?source=ARREARS")) as { id: string; unitId: string; reason: string }[]).find((b) => b.unitId === place.unitId)!;
        expect(row.reason).toBe("Rent overdue — please contact the management office");
        await api().delete(`/facility-unit-blocks/${row.id}`).set(as(admin)).expect(409);

        const [commission] = (await get(`/commissions?contractId=${ids.lease}`)) as { id: string; amount: number; status: string; payer: string }[];
        expect(commission).toMatchObject({ amount: 4500, status: "DUE", payer: "OWNER" });
        ids.commission = commission.id;
        // Its timeline line needs owner-billing.view
        const types = async (token: string) => ((await get(`/contracts/${ids.lease}`, token)).events as { type: string }[]).map((e) => e.type);
        expect(await types(admin)).toContain("OWNER_BILLING");
        expect(await types(viewer)).not.toContain("OWNER_BILLING");
    });

    it("paying the old rent clears the block; a bounced cheque brings it back; a manual block stays", async () => {
        // Installment 2 by cheque, installment 1 in cash (dated last month → it counts for last month's owner invoice)
        await post(`/rent-cheques/contracts/${ids.lease}`, { receivedOn: dohaDay(0), bankName: "QNB", drawerName: "E2E Tenant", cheques: [{ chequeNumber: `O${stamp}`, amount: 9000, chequeDate: dohaDay(0), installmentNumber: 2 }] }, 201);
        ids.cheque = (await get(`/rent-cheques?contractId=${ids.lease}`))[0].id;
        await post(`/rent-cheques/${ids.cheque}/deposit`, { depositedOn: dohaDay(0) }, 200);
        await post(`/rent-cheques/${ids.cheque}/clear`, { clearedOn: dohaDay(0) }, 200);
        expect(await blocks()).toEqual(["ARREARS"]); // installment 1 is still open

        const manual = await post("/facility-unit-blocks", { unitId: place.unitId, reason: "E2E: damage in the gym" }, 201);
        temp.blockIds.push(manual.body.id);
        const paid = await post(`/rent/contracts/${ids.lease}/payments`, { receivedOn: `${month}-15`, amount: 9000, method: "BANK_TRANSFER" }, 201);
        ids.payment = paid.body.id;
        expect(await blocks()).toEqual(["MANUAL"]);
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { companyId: imsId, entityId: ids.payment, action: "CREATE" } });
        expect(audit.summary).toMatch(/facility bookings allowed again/);

        await post(`/rent-cheques/${ids.cheque}/bounce`, { bouncedOn: dohaDay(0), reason: "Insufficient funds" }, 200);
        expect(await blocks()).toEqual(["ARREARS", "MANUAL"]);
        await api().delete(`/facility-unit-blocks/${manual.body.id}`).set(as(admin)).expect(200);
        expect(await blocks()).toEqual(["ARREARS"]);
    });

    it("a commission is approved by someone else (403), then paid to the agent", async () => {
        const denied = await post(`/commissions/${ids.commission}/approve`, {}, 403);
        expect(denied.body.message).toMatch(/another approver/);
        await post(`/commissions/${ids.commission}/pay`, { paidOn: dohaDay(0), method: "CASH" }, 409); // not approved yet
        await post(`/commissions/${ids.commission}/approve`, {}, 200, approver);
        await post(`/commissions/${ids.commission}/pay`, { paidOn: dohaDay(0), method: "CASH" }, 200);
    });

    it("generates one draft per period with the fee and the owner-paid commission", async () => {
        const first = await post("/owner-invoices/generate", { month, agreementIds: [ids.agreement] }, 200);
        expect(first.body.created).toHaveLength(1);
        ids.invoice = first.body.created[0].id;
        const again = await post("/owner-invoices/generate", { month, agreementIds: [ids.agreement] }, 200);
        expect(again.body).toMatchObject({ created: [], skipped: [{ reason: expect.stringMatching(/Already invoiced/) }] });

        const invoice = await get(`/owner-invoices/${ids.invoice}`);
        expect(invoice).toMatchObject({ status: "DRAFT", rentCollected: 9000, total: 5400, outOfDate: false }); // 900 + 4,500
        await api().patch(`/owner-invoices/${ids.invoice}`).set(as(admin)).send({ extraWorks: [{ description: "Lobby lights", amount: 100, reference: "WO-000123" }] }).expect(200);
        expect(await get(`/owner-invoices/${ids.invoice}`)).toMatchObject({ total: 5500 });
        await api().get(`/owner-invoices/${ids.invoice}`).set(as(assigned)).expect(404);
        await api().get(`/owner-statements/${ids.invoice}`).set(as(assigned)).expect(404);
        await post(`/commissions/${ids.commission}/cancel`, { reason: "E2E: should not work" }, 409);
    });

    it("is issued, settled from the rent paid to the owner (once), and then kept", async () => {
        const remittance = { paidOn: dohaDay(0), deductInvoice: true, method: "BANK_TRANSFER", reference: "E2E" };
        await post(`/owner-statements/${ids.invoice}/remittance`, remittance, 409); // still a draft
        await post(`/owner-invoices/${ids.invoice}/issue`, {}, 200);
        await api().patch(`/owner-invoices/${ids.invoice}`).set(as(admin)).send({ extraWorks: [] }).expect(409); // frozen
        await post(`/owner-invoices/${ids.invoice}/payments`, { paidOn: dohaDay(0), amount: 5500.01, method: "CASH" }, 400);

        const paid = await post(`/owner-statements/${ids.invoice}/remittance`, remittance, 201);
        expect(paid.body).toMatchObject({ amount: 3500, deducted: 5500 });
        expect(await get(`/owner-invoices/${ids.invoice}`)).toMatchObject({ status: "PAID", balance: 0 });
        await post(`/owner-statements/${ids.invoice}/remittance`, remittance, 409);
        await post(`/owner-invoices/${ids.invoice}/void`, { reason: "E2E: should not work" }, 409);

        // The tenant's payment is voided later: the invoice stays, the statement says it is corrected next time
        await post(`/rent/payments/${ids.payment}/void`, { reason: "E2E: typed on the wrong lease" }, 200);
        const statement = await get(`/owner-statements/${ids.invoice}`);
        expect(statement).toMatchObject({ changedSince: -9000, rentCollected: 9000, remittance: { amount: 3500, deducted: 5500 } });

        const row = await prisma.auditLog.findFirstOrThrow({ where: { companyId: imsId, entityId: ids.invoice, action: "STATUS_CHANGE" } });
        expect(row.buildingIds).toContain(place.buildingId);
    });

    it("the dashboard says the same as the lists, and the reports run", async () => {
        const dashboard = await get("/leasing-dashboard");
        for (const [section, path] of [["invoicesToIssue", "/owner-invoices?view=to-issue"], ["unpaidOwnerInvoices", "/owner-invoices?view=unpaid"], ["commissionsDue", "/commissions?view=due"]] as const) {
            expect(dashboard[section].count).toBe(((await get(path)) as unknown[]).length);
        }
        const blocked = (await get("/facility-unit-blocks?source=ARREARS")) as unknown[];
        expect((await get("/facility-dashboard")).arrearsBlocks).toEqual({ total: blocked.length });
        expect((await get("/leasing-dashboard", viewer)).commissionsDue).toBeUndefined();
        for (const key of ["owner-statement-summary", "management-fee-income", "commissions"]) {
            const report = await get(`/owner-reports/${key}?from=${dohaDay(-120)}&to=${dohaDay(0)}`);
            expect(report.kpis.length).toBeGreaterThan(0);
        }
    });
});
