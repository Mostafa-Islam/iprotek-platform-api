/**
 * File: test/email.e2e-spec.ts
 * Purpose: End-to-end tests of Step 41 (email outbox, monthly owner report, overdue rent notices) against the SEEDED dev database
 *          (run `npx prisma db seed` first) and Mailpit (`docker compose up -d`; SMTP 1025, web API 8025). vitest.config.e2e.ts
 *          switches the jobs off and points the mail server at Mailpit; the tests run the services for their OWN records only.
 *          Temporary records (all removed at the end, by their ids): a building with one unit, 2 parties, a management
 *          agreement with its invoice and report (+ the PDF), a lease with its schedule, payment and notices, the Master
 *          Tenant, the emails (database and Mailpit), 1 role + login, and the audit rows of those records.
 *          Covers: queue → Mailpit → SENT (Super Admin test email; company admins can't), a report held until the invoice is
 *          issued, sent once (job twice + by hand → 409), the PDF attached, Resend; overdue notice once per stage, reminder, cancelled
 *          when the rent was paid, the Notices tab; 403 without the module, nothing outside the scope.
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
import { EmailSenderService } from "../src/email/email-sender.service.js";
import { MonthlyReportsService } from "../src/leasing/monthly-reports/monthly-reports.service.js";
import { RentNoticesService } from "../src/leasing/rent/notices/rent-notices.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { removeInspections } from "./inspection-cleanup.js";

const TZ = "Asia/Qatar";
const MAILPIT = "http://localhost:8025/api/v1";
const DAY_MS = 86_400_000;

// A plain date n days from today in Doha
const dohaDay = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + n * DAY_MS));

// Last month in Doha, "YYYY-MM"
function lastMonth(): string {
    const [y, m] = dohaDay(0).split("-").map(Number);
    return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

type MailpitMessage = { ID: string; Subject: string; Attachments: number; From: { Name: string; Address: string } };

describe("Email outbox, owner reports and rent notices (e2e)", () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let sender: EmailSenderService;
    let admin: string; // tokens
    let demo: string;
    let platform: string;
    let assigned: string; // everything needed here, limited to another building
    let company = { id: "", code: "TNT-0001" };
    let graceDays = 0;
    const stamp = Date.now().toString(36);
    const month = lastMonth();
    const mail = { owner: `owner.${stamp}@e2e.test`, tenant: `tenant.${stamp}@e2e.test`, test: `test.${stamp}@e2e.test` };
    const place = { buildingId: "", unitId: "" };
    const temp = { contractIds: [] as string[], partyIds: [] as string[], roleIds: [] as string[], userIds: [] as string[] };
    const ids = { agreement: "", lease: "", invoice: "", owner: "", tenant: "" };

    const api = () => request(app.getHttpServer());
    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    const get = async (path: string, token = admin) => (await api().get(path).set(as(token)).expect(200)).body;
    const post = (path: string, body: object, expected: number, token = admin) => api().post(path).set(as(token)).send(body).expect(expected);

    async function login(email: string, password: string) {
        return (await api().post("/auth/login").send({ email, password }).expect(200)).body.accessToken as string;
    }

    // What Mailpit received for one address
    async function inbox(to: string): Promise<MailpitMessage[]> {
        const res = await fetch(`${MAILPIT}/search?query=${encodeURIComponent(`to:"${to}"`)}`);
        return ((await res.json()) as { messages: MailpitMessage[] }).messages;
    }

    // Sends only the emails of our own addresses
    const deliver = () => sender.run({ to: { in: Object.values(mail) } });
    const emailsTo = (to: string) => prisma.emailMessage.findMany({ where: { companyId: company.id, to }, orderBy: { createdAt: "asc" } });

    async function addParty(name: string, idNumber: string, email: string) {
        const res = await post("/lease-parties", { type: "INDIVIDUAL", name: `${name} ${stamp}`, phone: "+974 55003399", idType: "QID", idNumber, email }, 201);
        temp.partyIds.push(res.body.id);
        return res.body.id as string;
    }

    async function addContract(body: object) {
        const id = (await post("/contracts", body, 201)).body.id as string;
        temp.contractIds.push(id);
        await post(`/contracts/${id}/sign`, { signedOn: dohaDay(0) }, 200);
        return id;
    }

    beforeAll(async () => {
        const up = await fetch(`${MAILPIT}/info`).then((r) => r.ok, () => false);
        if (!up) throw new Error("Mailpit isn't running — docker compose up -d");

        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);
        sender = app.get(EmailSenderService);
        admin = await login("admin@ims.qa", "Admin@123");
        demo = await login("admin@demo.qa", "Admin@123");
        platform = await login("platform@iprotek.qa", "Platform@123");
        company = await prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true, code: true } });
        graceDays = (await get("/settings/rent")).value.graceDays;

        // Our own building: one empty unit
        place.buildingId = (await prisma.building.create({ data: { companyId: company.id, code: `E2M-${stamp}`, name: `E2E Mail Tower ${stamp}`, type: "residential" }, select: { id: true } })).id;
        const level = await prisma.level.create({ data: { companyId: company.id, buildingId: place.buildingId, code: "01", name: "Level 1", sortOrder: 1 }, select: { id: true } });
        place.unitId = (await prisma.unit.create({ data: { companyId: company.id, buildingId: place.buildingId, levelId: level.id, number: `E2M-${stamp}`, category: "UNIT", type: "apartment" }, select: { id: true } })).id;
        ids.owner = await addParty("E2E Mail Owner", "28800000031", mail.owner);
        ids.tenant = await addParty("E2E Mail Tenant", "28800000032", mail.tenant);

        // Whole building, monthly, running since before last month
        ids.agreement = await addContract({ kind: "MANAGEMENT", ownerPartyId: ids.owner, buildingId: place.buildingId, unitIds: [], startDate: dohaDay(-100), endDate: dohaDay(600), feeType: "FIXED", feeValue: 1000, paymentFrequency: "MONTHLY", services: ["RENT_COLLECTION"] });
        await post(`/contracts/${ids.agreement}/activate`, {}, 200);
        // First rent: overdue since today (the grace days ended yesterday)
        const start = dohaDay(-(graceDays + 1));
        ids.lease = await addContract({ kind: "TENANT_LEASE", ownerPartyId: ids.owner, tenantPartyId: ids.tenant, unitId: place.unitId, monthlyRent: 9000, paymentFrequency: "MONTHLY", chequeCount: 12, depositAmount: 0, startDate: start, endDate: dohaDay(350) });
        await post(`/contracts/${ids.lease}/activate`, { moveInDate: start }, 200);

        // Everything this test opens, but only for another building
        const other = await prisma.building.findFirstOrThrow({ where: { companyId: company.id, code: "BLD-002" }, select: { id: true } });
        const role = await prisma.role.create({ data: { companyId: company.id, name: `E2E Mail ${stamp}`, scope: "assigned", permissions: ["leasing.view", "rent.view", "owner-billing.view", "owner-billing.edit", "email-log.view", "email-log.edit"] } });
        temp.roleIds.push(role.id);
        const user = await prisma.user.create({ data: { companyId: company.id, roleId: role.id, email: `e2e.mail.${stamp}@ims.qa`, name: `E2E Mail ${stamp}`, passwordHash: await hash("Owner@1234", 10), status: "ACTIVE", buildings: { connect: { id: other.id } } } });
        temp.userIds.push(user.id);
        assigned = await login(user.email, "Owner@1234");
    });

    afterAll(async () => {
        if (!app) return; // Mailpit was not running: nothing was made
        try {
            const contractId = { in: temp.contractIds };
            const idOf = (rows: { id: string }[]) => rows.map((r) => r.id);
            const reports = await prisma.ownerReport.findMany({ where: { agreementId: contractId } });
            const emailIds = idOf(await prisma.emailMessage.findMany({ where: { companyId: company.id, to: { in: Object.values(mail) } }, select: { id: true } }));
            const invoiceIds = idOf(await prisma.ownerInvoice.findMany({ where: { agreementId: contractId }, select: { id: true } }));
            const paymentIds = idOf(await prisma.rentPayment.findMany({ where: { contractId }, select: { id: true } }));
            const residentIds = place.unitId ? idOf(await prisma.resident.findMany({ where: { unitId: place.unitId }, select: { id: true } })) : [];
            await prisma.auditLog.deleteMany({ where: { companyId: company.id, entityId: { in: [...temp.contractIds, ...temp.partyIds, ...emailIds, ...invoiceIds, ...paymentIds, ...residentIds, place.unitId] } } });
            // Rows that point to contracts (NoAction) first
            await prisma.emailMessage.deleteMany({ where: { id: { in: emailIds } } });
            await prisma.rentNotice.deleteMany({ where: { contractId } });
            await prisma.ownerReport.deleteMany({ where: { agreementId: contractId } });
            await app.get(StorageService).removeQuietly(reports.map((r) => r.storedName));
            await prisma.ownerInvoiceLine.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
            await prisma.ownerInvoice.deleteMany({ where: { id: { in: invoiceIds } } });
            await prisma.rentPayment.deleteMany({ where: { contractId } });
            await prisma.rentInstallment.deleteMany({ where: { contractId } });
            await prisma.contract.deleteMany({ where: { id: contractId } });
            await prisma.leaseParty.deleteMany({ where: { id: { in: temp.partyIds } } });
            if (place.unitId) await removeInspections(prisma, { unitIds: [place.unitId] });
            if (place.unitId) await prisma.residentStay.deleteMany({ where: { unitId: place.unitId } });
            await prisma.resident.deleteMany({ where: { id: { in: residentIds } } });
            if (place.buildingId) await prisma.building.deleteMany({ where: { id: place.buildingId } });
            await prisma.user.deleteMany({ where: { id: { in: temp.userIds } } });
            await prisma.role.deleteMany({ where: { id: { in: temp.roleIds } } });
            // Our messages in Mailpit, by id
            const messages = (await Promise.all(Object.values(mail).map(inbox))).flat().map((m) => m.ID);
            if (messages.length) await fetch(`${MAILPIT}/messages`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ IDs: messages }) });
        } finally {
            await app.close();
        }
    });

    it("a Super Admin test email goes queue → Mailpit → SENT; company admins can't send one", async () => {
        await post(`/platform/companies/${company.id}/test-email`, { to: mail.test }, 403); // a company token
        await post(`/platform/companies/${company.id}/test-email`, { to: "not an address" }, 400, platform);
        await post(`/platform/companies/${company.id}/test-email`, { to: mail.test }, 200, platform);
        expect((await emailsTo(mail.test)).map((e) => [e.type, e.status, e.buildingId])).toEqual([["test", "QUEUED", null]]);
        expect(await inbox(mail.test)).toHaveLength(0);

        expect(await deliver()).toEqual({ sent: 1, failed: 0, cancelled: 0 });
        expect(await deliver()).toEqual({ sent: 0, failed: 0, cancelled: 0 }); // once
        const [message] = await inbox(mail.test);
        expect(message.From.Address).toBe("no-reply@iprotek.local");
        const log = await get(`/email-log?q=${mail.test}`);
        expect(log.rows).toEqual([expect.objectContaining({ status: "SENT", canResend: true })]);
        expect(log.rows[0]).not.toHaveProperty("html");
        // A company-wide email (no building) isn't shown to a user of some buildings
        expect((await get(`/email-log?q=${mail.test}`, assigned)).total).toBe(0);
        await post(`/email-log/${log.rows[0].id}/resend`, {}, 404, assigned);
    });

    it("an owner report is held until the invoice is issued, then sent once", async () => {
        const reports = app.get(MonthlyReportsService);
        const run = () => reports.runAgreements(company, new Date(), { id: ids.agreement });
        const row = async () => ((await get(`/owner-monthly-reports?month=${month}`)).rows as { agreementId: string; state: string; sent: { email: { status: string } } | null }[]).find((r) => r.agreementId === ids.agreement)!;
        const path = `/owner-monthly-reports/${ids.agreement}/${month}`;

        expect(await row()).toMatchObject({ state: "HELD", sent: null });
        expect(await run()).toBe(0);
        const held = await post(`${path}/send`, {}, 409);
        expect(held.body.message).toMatch(/Held – invoice not issued/);
        const drafted = await post("/owner-invoices/generate", { month, agreementIds: [ids.agreement] }, 200);
        ids.invoice = drafted.body.created[0].id;
        expect(await run()).toBe(0); // a draft is not enough
        await post(`/owner-invoices/${ids.invoice}/issue`, {}, 200);

        expect((await row()).state).toBe("READY");
        expect(await run()).toBe(1);
        expect(await run()).toBe(0); // the next hour
        await post(`${path}/send`, {}, 409);
        expect(await prisma.ownerReport.count({ where: { agreementId: ids.agreement } })).toBe(1);

        expect((await deliver()).sent).toBe(1);
        const messages = await inbox(mail.owner);
        expect(messages).toHaveLength(1);
        expect(messages[0].Attachments).toBe(1);
        expect((await row()).sent?.email.status).toBe("SENT");

        // The kept PDF: opened with an audit row, not outside the scope
        const pdf = await api().get(`${path}/pdf?download=1`).set(as(admin)).expect(200);
        expect(pdf.headers["content-type"]).toBe("application/pdf");
        expect(await prisma.auditLog.count({ where: { companyId: company.id, entityId: ids.agreement, action: "DOWNLOAD" } })).toBe(1);
        await api().get(`${path}/pdf`).set(as(assigned)).expect(404);
        await post(`${path}/resend`, {}, 404, assigned);

        // Resend: a second email with the same PDF, not a second report
        await post(`${path}/resend`, {}, 200);
        await post(`${path}/resend`, {}, 409); // still waiting
        expect((await deliver()).sent).toBe(1);
        expect(await inbox(mail.owner)).toHaveLength(2);
        expect(await prisma.ownerReport.count({ where: { agreementId: ids.agreement } })).toBe(1);
    });

    it("an overdue notice is sent once per stage, and cancelled when the rent was paid first", async () => {
        const notices = app.get(RentNoticesService);
        const { reminder1Days, reminder2Days } = (await get("/settings/leasing-emails")).value;
        const run = (days: number) => notices.runInstallments(company, new Date(Date.now() + days * DAY_MS), { contractId: ids.lease });
        const stages = async () => (await prisma.rentNotice.findMany({ where: { contractId: ids.lease }, orderBy: { createdAt: "asc" } })).map((n) => n.stage);

        expect(await run(-1)).toBe(0); // the last grace day
        expect(await run(0)).toBe(1);
        expect(await run(0)).toBe(0); // the next hour
        // Two runs at the same moment
        const both = await Promise.all([run(reminder1Days), run(reminder1Days)]);
        expect(both[0] + both[1]).toBe(1);
        expect(await stages()).toEqual(["OVERDUE", "REMINDER_1"]);
        expect((await deliver()).sent).toBe(2);
        expect(await inbox(mail.tenant)).toHaveLength(2);

        // Reminder 2 is queued, then the rent is paid before it goes out
        expect(await run(reminder2Days)).toBe(1);
        await post(`/rent/contracts/${ids.lease}/payments`, { receivedOn: dohaDay(0), amount: 9000, method: "BANK_TRANSFER" }, 201);
        expect(await deliver()).toEqual({ sent: 0, failed: 0, cancelled: 1 });
        expect(await inbox(mail.tenant)).toHaveLength(2);
        const cancelled = (await emailsTo(mail.tenant)).find((e) => e.status === "CANCELLED")!;
        await post(`/email-log/${cancelled.id}/resend`, {}, 409);
        expect(await run(reminder2Days)).toBe(0);

        // The contract page
        const tab = await get(`/rent/contracts/${ids.lease}/notices`);
        expect(tab.recipientEmail).toBe(mail.tenant);
        expect((tab.rows as { stage: string; emailStatus: string }[]).map((r) => [r.stage, r.emailStatus])).toEqual([["REMINDER_2", "CANCELLED"], ["REMINDER_1", "SENT"], ["OVERDUE", "SENT"]]);
        await api().get(`/rent/contracts/${ids.lease}/notices`).set(as(assigned)).expect(404);
    });

    it("the leasing parts need the module; the Email log is core", async () => {
        await api().get("/owner-monthly-reports").set(as(demo)).expect(403);
        await api().get("/settings/leasing-emails").set(as(demo)).expect(403);
        await get("/email-log", demo);
        await get("/settings/email", demo);
    });
});
