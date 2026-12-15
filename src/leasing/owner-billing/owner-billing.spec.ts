/**
 * File: src/leasing/owner-billing/owner-billing.spec.ts
 * Purpose: Unit tests of owner invoicing (Step 40, #15):
 *          - the pure rules: billing periods, fee, corrections, statement, remittance, invoice flow
 *          - the services on the in-memory database: generate once (idempotent), a draft out of date can't be issued, frozen after
 *            issue, a bounced payment corrected on the next invoice, payments + void, settle by deduction (never twice), a
 *            void frees the commission, four-eyes on commissions, the scope filter, lock first + ONE audit row
 *          Run: npm test
 */
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { AuditService } from "../../audit/audit.service.js";
import type { DataScope, DataScopeService } from "../../auth/data-scope.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import { CommissionsService } from "../commissions/commissions.service.js";
import { RentLedgerService } from "../rent/rent-ledger.service.js";
import type { RentService } from "../rent/rent.service.js";
import { memoryDb } from "../testing/memory-db.js";
import { billingPeriod, calendarPeriod, coveredShare, isFinished, lastFinishedPeriod } from "./billing-period.js";
import { OwnerFiguresService } from "./owner-figures.service.js";
import { invoiceMoveProblem, paidStatus } from "./owner-invoice-status.js";
import { invoiceScope, OwnerInvoicesService } from "./owner-invoices.service.js";
import { feeLines, managementFee, ownerStatement, remittanceSplit, rentCorrection } from "./owner-statement-math.js";
import { OwnerStatementsService } from "./owner-statements.service.js";

const TODAY = "2026-12-15";
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const REASON = "Wrong amounts on it";

// ---------- Periods ----------

describe("billing periods", () => {
    const monthly = { startDate: "2026-02-18", endDate: "2029-02-17", frequency: "MONTHLY" as const };
    const quarterly = { startDate: "2026-07-18", endDate: "2028-07-17", frequency: "QUARTERLY" as const };

    it("are calendar periods clipped to the agreement", () => {
        expect(calendarPeriod("2026-08-10", "QUARTERLY")).toEqual({ start: "2026-07-01", end: "2026-09-30" });
        expect(calendarPeriod("2026-11-30", "HALF_YEARLY")).toEqual({ start: "2026-07-01", end: "2026-12-31" });
        expect(calendarPeriod("2028-02-05", "MONTHLY")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
        expect(billingPeriod(monthly, "2026-02")).toEqual({ start: "2026-02-18", end: "2026-02-28" });
        expect(billingPeriod(monthly, "2026-10")).toEqual({ start: "2026-10-01", end: "2026-10-31" });
        expect(billingPeriod(monthly, "2026-01")).toBeNull(); // before it started
    });

    it("belong to the month they end in", () => {
        expect(billingPeriod(quarterly, "2026-09")).toEqual({ start: "2026-07-18", end: "2026-09-30" });
        expect(billingPeriod(quarterly, "2026-08")).toBeNull();
        // It ended early, on 10 August: the last period ends there
        expect(billingPeriod({ ...quarterly, endDate: "2026-08-10" }, "2026-08")).toEqual({ start: "2026-07-18", end: "2026-08-10" });
        expect(billingPeriod({ ...quarterly, endDate: "2026-08-10" }, "2026-09")).toBeNull();
    });

    it("are invoiced when they are over", () => {
        expect(isFinished({ start: "2026-12-01", end: "2026-12-31" }, TODAY)).toBe(false);
        expect(isFinished({ start: "2026-11-01", end: "2026-11-30" }, "2026-11-30")).toBe(false); // still its last day
        expect(lastFinishedPeriod(monthly, TODAY)).toEqual({ start: "2026-11-01", end: "2026-11-30" });
        expect(lastFinishedPeriod(quarterly, TODAY)).toEqual({ start: "2026-07-18", end: "2026-09-30" });
        expect(lastFinishedPeriod({ ...monthly, startDate: "2026-12-01" }, TODAY)).toBeNull();
        expect(lastFinishedPeriod({ ...monthly, endDate: "2026-12-10" }, TODAY)).toEqual({ start: "2026-12-01", end: "2026-12-10" });
    });

    it("know how much of the period is covered", () => {
        expect(coveredShare({ start: "2026-07-18", end: "2026-09-30" }, "QUARTERLY")).toEqual({ days: 75, of: 92 });
        expect(coveredShare({ start: "2026-10-01", end: "2026-10-31" }, "MONTHLY")).toEqual({ days: 31, of: 31 });
    });
});

// ---------- Figures ----------

describe("owner figures", () => {
    const full = { days: 31, of: 31 };

    it("the fee: % of the rent collected, or fixed (by days in a partial period)", () => {
        expect(managementFee({ type: "PERCENT", value: 8, share: full }, 22500)).toBe(1800);
        expect(managementFee({ type: "PERCENT", value: 7.5, share: full }, 333.33)).toBe(25);
        expect(managementFee({ type: "FIXED", value: 2500, share: full }, 0)).toBe(2500);
        expect(managementFee({ type: "FIXED", value: 2500, share: { days: 75, of: 92 } }, 0)).toBe(2038.04);
    });

    it("late changes of invoiced periods come as a correction, once", () => {
        // October counted 22,500; a 9,000 cheque bounced after the invoice
        const october = { collectedNow: 13500, rentCollected: 22500, rentCorrection: 0 };
        expect(rentCorrection(20000, [october])).toBe(-9000);
        // November took it over → nothing is left for December
        expect(rentCorrection(20000, [october, { collectedNow: 20000, rentCollected: 20000, rentCorrection: -9000 }])).toBe(0);
        // Never below 0: the rest waits for the next invoice
        expect(rentCorrection(5000, [october])).toBe(-5000);
        expect(rentCorrection(5000, [october, { collectedNow: 5000, rentCollected: 5000, rentCorrection: -5000 }])).toBe(-4000);
        // A back-dated payment adds
        expect(rentCorrection(0, [{ collectedNow: 1000, rentCollected: 0, rentCorrection: 0 }])).toBe(1000);
    });

    it("the fee lines follow the correction and never add up below 0", () => {
        const fee = { type: "PERCENT" as const, value: 8, share: full };
        expect(feeLines(fee, 20000, -9000).map((l) => [l.kind, l.amount])).toEqual([["MANAGEMENT_FEE", 1600], ["FEE_CORRECTION", -720]]);
        expect(feeLines(fee, 5000, -5000).reduce((sum, l) => sum + l.amount, 0)).toBe(0);
        expect(feeLines({ ...fee, type: "FIXED", value: 2500 }, 20000, -9000)).toHaveLength(1); // a fixed fee doesn't move
    });

    it("the net leaves out what the owner already paid (no double deduction)", () => {
        const lines = [{ kind: "MANAGEMENT_FEE", amount: 1800 }, { kind: "EXTRA_WORK", amount: 350.5 }, { kind: "COMMISSION", amount: 4500 }];
        const base = { rentCollected: 22500, rentCorrection: 0, lines };
        expect(ownerStatement({ ...base, payments: [] })).toMatchObject({ fee: 1800, extraWorks: 350.5, commissions: 4500, invoiceTotal: 6650.5, toDeduct: 6650.5, net: 15849.5, ownerOwes: 0 });
        expect(ownerStatement({ ...base, payments: [{ method: "BANK_TRANSFER", amount: 6650.5 }] })).toMatchObject({ paidByOwner: 6650.5, toDeduct: 0, net: 22500 });
        // A voided payment counts for nothing; the deduction itself isn't "paid by the owner"
        expect(ownerStatement({ ...base, payments: [{ method: "CASH", amount: 100 }, { method: "CASH", amount: -100 }, { method: "DEDUCTION", amount: 6650.5 }] }).net).toBe(15849.5);
        expect(ownerStatement({ ...base, rentCollected: 2000, payments: [] })).toMatchObject({ net: 0, ownerOwes: 4650.5 });
    });

    it("a remittance deducts at most the rent collected", () => {
        expect(remittanceSplit(22500, 1800, true)).toEqual({ deducted: 1800, amount: 20700 });
        expect(remittanceSplit(22500, 1800, false)).toEqual({ deducted: 0, amount: 22500 });
        expect(remittanceSplit(1000, 1800, true)).toEqual({ deducted: 1000, amount: 0 });
    });

    it("the invoice flow", () => {
        expect(invoiceMoveProblem("DRAFT", "ISSUED")).toBeNull();
        expect(invoiceMoveProblem("ISSUED", "VOID")).toBeNull();
        expect(invoiceMoveProblem("DRAFT", "VOID")).toMatch(/cancelled, not voided/);
        expect(invoiceMoveProblem("ISSUED", "CANCELLED")).toMatch(/void it instead/);
        expect(invoiceMoveProblem("PART_PAID", "VOID")).toMatch(/has payments/);
        expect(invoiceMoveProblem("VOID", "ISSUED")).toMatch(/already void/);
        expect([paidStatus(100, 0), paidStatus(100, 40), paidStatus(100, 100), paidStatus(0, 0)]).toEqual(["ISSUED", "PART_PAID", "PAID", "PAID"]);
    });
});

// ---------- The services ----------

function setup(opts: { agreement?: Record<string, unknown>; scope?: DataScope } = {}) {
    const { table, log, base, audit } = memoryDb();
    const user = { id: "u-admin" };

    // MGT-0001: the whole of Pearl Tower, 8 % of the rent collected, monthly, since 18 Feb
    const agreement = {
        id: "m1",
        companyId: "c1",
        code: "MGT-0001",
        kind: "MANAGEMENT",
        status: "ACTIVE",
        buildingId: "b1",
        startDate: d("2026-02-18"),
        endDate: d("2029-02-17"),
        plannedEndDate: null,
        endedOn: null,
        paymentFrequency: "MONTHLY",
        feeType: "PERCENT",
        feeValue: 8,
        renewalOfId: null,
        ownerPartyId: "owner",
        ownerParty: { id: "owner", code: "PTY-0001", name: "Al Mana", nameAr: "المانع", phone: "", email: null, crNumber: null },
        building: { id: "b1", code: "BLD-001", name: "Pearl Tower" },
        units: [],
        ...opts.agreement,
    };
    const contracts = table("contract");
    contracts.rows.push(agreement);
    const lease = { id: "k1", code: "LSE-000001", buildingId: "b1", renewalOfId: null, building: { name: "Pearl Tower" }, tenantParty: { name: "Ahmed" }, ownerParty: { id: "owner", name: "Al Mana" }, units: [{ unit: { id: "unit-1", number: "U-0301" } }] };

    contracts.rows.push({ ...lease, companyId: "c1", kind: "TENANT_LEASE" });
    const parties = table("party");
    parties.rows.push({ id: "agent", name: "Doha Homes" });

    const payments = table("payment", { companyId: "c1", status: "ACTIVE", method: "CASH" }, () => ({ contract: lease, receipt: null }));
    const receipts = table("receipt");
    const commissions = table("commission", { companyId: "c1", contractId: "k1", agentPartyId: "agent", invoiceId: null, status: "DUE" }, (r) => ({ agentParty: { id: "agent", code: "PTY-0009", name: "Doha Homes" }, contract: lease, invoice: invoices.rows.find((i) => i.id === r.invoiceId) ?? null }));
    const lines = table("line");
    const paid = table("ownerPayment", { reversesId: null, remittanceId: null });
    const remittances = table("remittance", { voidedAt: null });
    const invoices = table("invoice", { status: "DRAFT", rentCollected: 0, rentCorrection: 0, total: 0, paidAmount: 0, closedAt: null, issuedOn: null }, (r) => ({
        agreement,
        lines: lines.rows.filter((l) => l.invoiceId === r.id),
        payments: paid.rows.filter((p) => p.invoiceId === r.id).map((p) => ({ ...p, receipt: null, reversedBy: paid.rows.find((x) => x.reversesId === p.id) ?? null })),
        remittances: remittances.rows.filter((x) => x.invoiceId === r.id && !x.voidedAt),
    }));
    const ownerPayments = {
        ...paid,
        findFirst: async (a: { where: Record<string, unknown> }) => {
            const p = await paid.findFirst(a);
            return p && { ...p, invoice: await invoices.findUnique({ where: { id: p.invoiceId } }), receipt: { code: "RCPT-000001" } };
        },
    };
    const prisma = {
        contract: contracts,
        leaseParty: parties,
        rentPayment: payments,
        rentReceipt: receipts,
        commission: commissions,
        ownerInvoice: invoices,
        ownerInvoiceLine: lines,
        ownerInvoicePayment: ownerPayments,
        ownerRemittance: { ...remittances, findFirst: async (a: { where: Record<string, unknown> }) => { const r = await remittances.findFirst(a); return r && { ...r, invoice: await invoices.findUnique({ where: { id: r.invoiceId } }) }; } },
        leasingEvent: { create: async () => null },
        ...base((): unknown => prisma),
    };

    const scopes = { actor: async () => ({ userId: user.id, name: user.id, staffId: null, permissions: ["*"], scope: opts.scope ?? { kind: "all" } }) } as unknown as DataScopeService;
    const settings = { companyToday: async () => d(TODAY), getSetting: async () => ({ commissionFourEyes: true }) } as unknown as SettingsService;
    const rent = { companyHeader: async () => ({ name: "IMS" }) } as unknown as RentService;
    const db = prisma as unknown as PrismaService;
    const log1 = audit as unknown as AuditService;
    const figures = new OwnerFiguresService();
    const service = new OwnerInvoicesService(db, log1, scopes, settings, figures, new RentLedgerService(db), rent);
    return {
        prisma,
        audit,
        log,
        user,
        invoices: service,
        statements: new OwnerStatementsService(db, scopes, settings, service, figures, rent),
        commissions: new CommissionsService(db, log1, scopes, settings),
        // Rent received on a day
        collect: (on: string, amount: number) => payments.create({ data: { receivedOn: d(on), amount } }) as Promise<{ id: string }>,
        generate: (month: string) => service.generate("TNT-0001", "u", { month }),
        row: (n = 0) => invoices.rows[n],
    };
}
type Setup = ReturnType<typeof setup>;

// October with 22,500 collected, issued: fee 1,800
async function issued(s: Setup) {
    await s.collect("2026-10-05", 13500);
    await s.collect("2026-10-31", 9000);
    const { created } = await s.generate("2026-10");
    await s.invoices.issue("TNT-0001", "u", created[0].id);
    return created[0].id;
}

describe("owner invoices", () => {
    it("drafts one invoice per agreement and period — a second run skips it", async () => {
        const s = setup();
        await s.collect("2026-10-05", 13500);
        await s.collect("2026-11-01", 9000); // the next period
        const first = await s.generate("2026-10");
        expect(first.created).toMatchObject([{ code: "OINV-000001", agreementCode: "MGT-0001" }]);
        expect(s.log.indexOf("lock")).toBeLessThan(s.log.indexOf("invoice.create"));
        expect(s.row()).toMatchObject({ status: "DRAFT", rentCollected: 13500, total: 1080 });
        expect(s.audit.log).toHaveBeenCalledTimes(1);

        await expect(s.generate("2026-10")).resolves.toMatchObject({ created: [], skipped: [{ reason: "Already invoiced (OINV-000001)" }] });
        expect(s.prisma.ownerInvoice.rows).toHaveLength(1);
        await expect(s.generate("2026-12")).resolves.toMatchObject({ created: [], skipped: [{ reason: "The period runs until 2026-12-31" }] });
    });

    it("leaves voided payments out", async () => {
        const s = setup();
        await s.collect("2026-10-05", 13500);
        (s.prisma.rentPayment.rows[0] as Record<string, unknown>).status = "VOIDED";
        await s.generate("2026-10");
        expect(s.row()).toMatchObject({ rentCollected: 0, total: 0 });
    });

    it("keeps the extra works when it is recalculated; an out-of-date draft can't be issued", async () => {
        const s = setup();
        await s.collect("2026-10-05", 10000);
        const { created } = await s.generate("2026-10");
        const id = created[0].id;
        await s.invoices.update("TNT-0001", "u", id, { extraWorks: [{ description: "Lobby painting", amount: 350.5, reference: "WO-000123" }], notes: null });
        expect(s.row().total).toBe(1150.5);

        await s.collect("2026-10-20", 5000); // typed late
        expect((await s.invoices.findOne("TNT-0001", "u", id)).outOfDate).toBe(true);
        await expect(s.invoices.issue("TNT-0001", "u", id)).rejects.toThrow("recalculate it");
        await s.invoices.recalculate("TNT-0001", "u", id);
        expect(s.row().total).toBe(1550.5);
        await s.invoices.issue("TNT-0001", "u", id);
        expect(s.row()).toMatchObject({ status: "ISSUED", ownerName: "Al Mana" });
        await expect(s.invoices.update("TNT-0001", "u", id, { extraWorks: [], notes: null })).rejects.toThrow("only a draft can change");
    });

    it("stays frozen after a bounce — the next invoice takes the correction", async () => {
        const s = setup();
        const id = await issued(s);
        (s.prisma.rentPayment.rows[1] as Record<string, unknown>).status = "VOIDED"; // 9,000 bounced
        expect(s.row()).toMatchObject({ rentCollected: 22500, total: 1800 });
        expect((await s.statements.findOne("TNT-0001", "u", id)).changedSince).toBe(-9000);

        await s.collect("2026-11-10", 20000);
        await s.generate("2026-11");
        expect(s.row(1)).toMatchObject({ rentCollected: 20000, rentCorrection: -9000, total: 880 }); // 8 % of 11,000
    });

    it("takes payments up to the balance; a void reverses once", async () => {
        const s = setup();
        const id = await issued(s);
        const pay = (amount: number) => s.invoices.pay("TNT-0001", "u", id, { paidOn: TODAY, amount, method: "BANK_TRANSFER" });
        await expect(pay(1800.01)).rejects.toThrow("Only QAR 1,800.00 is still to pay");
        await expect(pay(800)).resolves.toMatchObject({ receiptCode: "RCPT-000001" });
        expect(s.row()).toMatchObject({ status: "PART_PAID", paidAmount: 800 });
        await pay(1000);
        expect(s.row().status).toBe("PAID");
        await expect(s.invoices.voidInvoice("TNT-0001", "u", id, { reason: REASON })).rejects.toThrow("has payments");

        const first = s.prisma.ownerInvoicePayment.rows[0].id;
        await s.invoices.voidPayment("TNT-0001", "u", first, { reason: REASON });
        expect(s.row()).toMatchObject({ status: "PART_PAID", paidAmount: 1000 });
        expect(s.prisma.ownerInvoicePayment.rows.map((p) => p.amount)).toEqual([800, 1000, -800]);
        await expect(s.invoices.voidPayment("TNT-0001", "u", first, { reason: REASON })).rejects.toThrow("already voided");
    });

    it("a void frees the period and its commission", async () => {
        const s = setup();
        await s.prisma.commission.create({ data: { code: "COM-000001", contractId: "k1", payer: "OWNER", basis: "MONTHS_OF_RENT", value: 0.5, amount: 4500, status: "APPROVED" } });
        const id = await issued(s);
        expect(s.row().total).toBe(6300);
        expect(s.prisma.ownerInvoiceLine.rows[1].description).toBe("Agent commission — Doha Homes, LSE-000001 (U-0301), 0.5 month(s) of rent");
        expect(s.prisma.commission.rows[0].invoiceId).toBe(id);
        await expect(s.commissions.cancel("TNT-0001", "u", s.prisma.commission.rows[0].id, { reason: REASON })).rejects.toThrow("is on owner invoice OINV-000001");

        await s.invoices.voidInvoice("TNT-0001", "u", id, { reason: REASON });
        expect(s.prisma.commission.rows[0].invoiceId).toBeNull();
        await expect(s.generate("2026-10")).resolves.toMatchObject({ created: [{ code: "OINV-000002" }] });
        expect(s.row(1).total).toBe(6300);
    });
});

describe("remittance to the owner", () => {
    const remit = (s: Setup, id: string, over: object = {}) => s.statements.remit("TNT-0001", "u", id, { paidOn: TODAY, deductInvoice: true, method: "BANK_TRANSFER", ...over });

    it("settles the invoice from the rent in one go, once; its void brings both back", async () => {
        const s = setup();
        const id = await issued(s);
        await expect(remit(s, id, { method: null })).rejects.toThrow("Select how the owner was paid");
        const fresh = setup();
        const invoiceId = await issued(fresh);
        await expect(remit(fresh, invoiceId)).resolves.toMatchObject({ amount: 20700, deducted: 1800 });
        expect(fresh.row()).toMatchObject({ status: "PAID", paidAmount: 1800 });
        await expect(remit(fresh, invoiceId)).rejects.toThrow("already paid to the owner");
        await expect(fresh.invoices.voidPayment("TNT-0001", "u", fresh.prisma.ownerInvoicePayment.rows[0].id, { reason: REASON })).rejects.toThrow("void that remittance instead");

        await fresh.statements.voidRemittance("TNT-0001", "u", fresh.prisma.ownerRemittance.rows[0].id, { reason: REASON });
        expect(fresh.row()).toMatchObject({ status: "ISSUED", paidAmount: 0 });
        await expect(fresh.statements.voidRemittance("TNT-0001", "u", fresh.prisma.ownerRemittance.rows[0].id, { reason: REASON })).rejects.toThrow("already voided");
    });

    it("pays the whole rent when the owner paid the invoice apart", async () => {
        const s = setup();
        const id = await issued(s);
        await s.invoices.pay("TNT-0001", "u", id, { paidOn: TODAY, amount: 1800, method: "CASH" });
        await expect(remit(s, id)).resolves.toMatchObject({ amount: 22500, deducted: 0 });
    });

    it("needs an issued invoice", async () => {
        const s = setup();
        await s.collect("2026-10-05", 100);
        const { created } = await s.generate("2026-10");
        await expect(remit(s, created[0].id)).rejects.toThrow("Issue OINV-000001 first");
    });
});

describe("commissions", () => {
    it("four-eyes, then paid to the agent — each move locks first and writes ONE audit row", async () => {
        const s = setup();
        await s.prisma.commission.create({ data: { code: "COM-000001", contractId: "k1", payer: "TENANT", basis: "MONTHS_OF_RENT", value: 0.5, amount: 4500, createdById: "u-admin" } });
        const id = s.prisma.commission.rows[0].id;
        await expect(s.commissions.approve("TNT-0001", "u", id)).rejects.toBeInstanceOf(ForbiddenException);
        s.user.id = "u-other";
        await s.commissions.approve("TNT-0001", "u", id);
        expect(s.log.at(-2)).toBe("lock");
        expect(s.audit.log).toHaveBeenCalledTimes(1);
        await s.commissions.pay("TNT-0001", "u", id, { paidOn: TODAY, method: "CASH" });
        expect(s.prisma.commission.rows[0].status).toBe("PAID");
        await expect(s.commissions.cancel("TNT-0001", "u", id, { reason: REASON })).rejects.toThrow("already paid");
    });

    it("are made from the lease's terms; a renewal only when the setting says so", async () => {
        const s = setup();
        const lease = { id: "k1", companyId: "c1", monthlyRent: 9000, renewalOfId: null as string | null, agentPartyId: "agent", commissionBasis: "MONTHS_OF_RENT" as const, commissionValue: 0.5, commissionPayer: "OWNER" as const };
        const make = (over: object, onRenewal = false) => s.commissions.createForActivation(s.prisma as never, { ...lease, ...over }, onRenewal, { userId: "u", name: "Admin" });
        await expect(make({})).resolves.toBe("commission COM-000001 due");
        expect(s.prisma.commission.rows[0]).toMatchObject({ amount: 4500, payer: "OWNER", createdById: "u" });
        await expect(make({ renewalOfId: "k0" })).resolves.toBeNull();
        await expect(make({ renewalOfId: "k0" }, true)).resolves.toBe("commission COM-000002 due");
        await expect(make({ agentPartyId: null })).resolves.toBeNull();
    });
});

describe("scope", () => {
    it("goes through the agreement: my buildings / the ones I made", () => {
        expect(invoiceScope({ kind: "all" })).toEqual({ agreement: { is: {} } });
        expect(invoiceScope({ kind: "assigned", buildingIds: ["b2"] })).toEqual({ agreement: { is: { buildingId: { in: ["b2"] } } } });
        expect(invoiceScope({ kind: "own", userId: "u1", staffId: null })).toEqual({ agreement: { is: { createdById: "u1" } } });
    });

    it("an unknown id → 404", async () => {
        await expect(setup().invoices.findOne("TNT-0001", "u", "nope")).rejects.toBeInstanceOf(NotFoundException);
    });
});
