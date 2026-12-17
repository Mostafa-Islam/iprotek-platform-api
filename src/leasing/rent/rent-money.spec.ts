/**
 * File: src/leasing/rent/rent-money.spec.ts
 * Purpose: Unit tests of the rent money flows (Step 39) — RentLedgerService, RentService, ChequesService and DepositsService on
 *          a small in-memory database (tables with the few Prisma calls they use):
 *          - schedule: made once, waiting cheques are linked, "settled before the system"
 *          - payment oldest first with a receipt, too much → 400, a split; void → due again; a second void → 409; a cheque's
 *            payment can't be voided by hand
 *          - cheque: deposit → clear = payment + receipt, surplus = tenant credit; bounce after clearing → due again; replace;
 *            a cancelled installment → "return it to the tenant" (409)
 *          - the lease ends: later installments cancelled, money paid on them = credit
 *          - deposit: only the top-up still due; settlement (four-eyes 403, unpaid rent pays the installment, held → 0);
 *            renewal takes over the deposit
 *          - the facility block for overdue rent (Step 40): set / cleared with pay, void, bounce, waive and the lease's end; a
 *            MANUAL block is never touched; the hourly job writes an audit row only when something changed
 *          - the lease is locked before anything is written, and every write logs ONE audit row with the unit
 *          Run: npm test
 */
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import type { AuditService } from "../../audit/audit.service.js";
import type { DataScopeService } from "../../auth/data-scope.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import { ChequesService } from "../cheques/cheques.service.js";
import { DepositsService } from "../deposits/deposits.service.js";
import type { Tx } from "../leasing-scope.js";
import { UnitRestrictionsService } from "../../locations/restrictions/unit-restrictions.service.js";
import type { SubscriptionsService } from "../../subscriptions/subscriptions.service.js";
import { memoryDb, type Row } from "../testing/memory-db.js";
import { ArrearsRestrictionService } from "./arrears-restriction.service.js";
import { RentLedgerService } from "./rent-ledger.service.js";
import { RentService } from "./rent.service.js";

const TODAY = "2026-12-14";
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const REASON = "Typed on the wrong lease";

function setup(opts: { permissions?: string[]; contract?: Record<string, unknown>; user?: string } = {}) {
    const { table, log, base, audit } = memoryDb();
    const user = { id: opts.user ?? "u-admin" };

    // One lease of U-0301: 12 × QAR 9,000 from 1 Sep 2026 (4 installments due by today)
    const contract = {
        id: "k1",
        companyId: "c1",
        code: "LSE-000001",
        kind: "TENANT_LEASE",
        status: "ACTIVE",
        buildingId: "b1",
        startDate: d("2026-09-01"),
        endDate: d("2027-08-31"),
        endedOn: null,
        monthlyRent: 9000,
        paymentFrequency: "MONTHLY",
        chequeCount: 12,
        depositAmount: 9000,
        freeMonths: 0,
        renewalOfId: null,
        building: { id: "b1", code: "BLD-001", name: "Pearl Tower" },
        tenantParty: { id: "p1", name: "Ahmed" },
        units: [{ unit: { id: "unit-1", number: "U-0301" } }],
        ...opts.contract,
    };
    const contracts = table("contract");
    contracts.rows.push(contract as unknown as Row);
    const contractOf = (id: unknown) => contracts.rows.find((c) => c.id === id) ?? null;

    const installments = table("installment", { paidAmount: 0, waivedAmount: 0, status: "DUE", settledBefore: false, note: null }, (r) => ({ contract: contractOf(r.contractId) }));
    const receipts = table("receipt");
    const allocations = table("allocation");
    const payments = table("payment", { status: "ACTIVE" }, (r) => ({ contract: contractOf(r.contractId), receipt: receipts.rows.find((x) => x.paymentId === r.id) ?? null, allocations: allocations.rows.filter((a) => a.paymentId === r.id) }));
    const cheques = table("cheque", { status: "RECEIVED", depositedOn: null, installmentId: null }, (r) => ({
        contract: contractOf(r.contractId),
        installment: installments.rows.find((i) => i.id === r.installmentId) ?? null,
        payment: payments.rows.find((p) => p.chequeId === r.id) ?? null,
        replaces: null,
        replacedBy: null,
    }));
    const entries = table("entry", { reversesId: null });
    const settlements = table("settlement", { status: "REQUESTED", closedAt: null });
    const deductions = table("deduction");
    const deposits = table("deposit", { heldAmount: 0, status: "HELD", offerId: null, contractId: null }, (r) => ({
        contract: contractOf(r.contractId),
        offer: null,
        entries: entries.rows.filter((e) => e.depositId === r.id),
        settlements: settlements.rows.filter((s) => s.depositId === r.id).map((s) => ({ ...s, deductions: [] })),
    }));
    // Nested deductions of a new settlement
    const createSettlement = settlements.create;
    settlements.create = async ({ data }) => {
        const { deductions: nested, ...rest } = data as { deductions: { create: Record<string, unknown>[] } };
        const row = await createSettlement({ data: rest });
        for (const x of nested.create) await deductions.create({ data: { ...x, settlementId: row!.id } });
        return row;
    };

    // Step 40: the core restrictions of the unit (one row per unit, kind and source)
    const companies = table("company");
    companies.rows.push({ id: "c1", code: "TNT-0001", status: "ACTIVE" });
    const contractUnits = table("contractUnit");
    contractUnits.rows.push({ id: "cu1", companyId: "c1", contractId: "k1", unitId: "unit-1" });
    const unitRows = table("unit");
    unitRows.rows.push({ id: "unit-1", number: "U-0301", buildingId: "b1" });
    const rows = table("restriction");
    const sameKey = (k: Record<string, unknown>) => rows.findFirst({ where: { unitId: k.unitId, kind: k.kind, source: k.source } });
    const restrictions = {
        ...rows,
        findUnique: async ({ where }: { where: { unitId_kind_source: Record<string, unknown> } }) => sameKey(where.unitId_kind_source),
        createManyAndReturn: async ({ data }: { data: Record<string, unknown>[] }) => ((await sameKey(data[0])) ? [] : [await rows.create({ data: data[0] })]),
    };

    const prisma = {
        contract: contracts,
        rentInstallment: installments,
        rentAllocation: allocations,
        rentPayment: payments,
        rentReceipt: receipts,
        rentCheque: cheques,
        deposit: deposits,
        depositEntry: entries,
        depositSettlement: settlements,
        depositDeduction: deductions,
        depositClaim: table("claim"),
        leasingEvent: { create: async () => null },
        company: companies,
        contractUnit: contractUnits,
        unit: unitRows,
        unitRestriction: restrictions,
        ...base((): unknown => prisma),
    };
    const scopes = { actor: async () => ({ userId: user.id, name: user.id, staffId: null, permissions: opts.permissions ?? ["*"], scope: { kind: "all" } }) } as unknown as DataScopeService;
    const setting = { graceDays: 5, bouncedChequeFee: 150, refundFourEyes: true, companyDisplayName: "", restrictOnArrears: true, restrictAfterDays: 30, restrictMinAmount: 1 };
    const module = { active: true };
    const settings = { companyToday: async () => d(TODAY), getSetting: async () => setting } as unknown as SettingsService;
    const db = prisma as unknown as PrismaService;
    const ledger = new RentLedgerService(db);
    const restriction = new ArrearsRestrictionService(db, audit as unknown as AuditService, settings, { hasModule: async () => module.active } as unknown as SubscriptionsService, new UnitRestrictionsService(db));
    const depositsService = new DepositsService(db, audit as unknown as AuditService, scopes, settings, ledger);
    return {
        prisma,
        tx: prisma as unknown as Tx,
        log,
        audit,
        user,
        setting,
        module,
        restriction,
        // Who blocks the unit now: ["MANUAL", "ARREARS"]
        blocks: () => rows.rows.map((x) => x.source),
        ledger,
        contract,
        deposits: depositsService,
        rent: new RentService(db, audit as unknown as AuditService, scopes, settings, ledger, depositsService, restriction),
        cheques: new ChequesService(db, audit as unknown as AuditService, scopes, settings, ledger, restriction),
        // Installment n as "PAID 9000"
        show: (n: number) => {
            const i = installments.rows.find((r) => r.number === n)!;
            return `${i.status as string} ${i.paidAmount as number}`;
        },
    };
}
type Setup = ReturnType<typeof setup>;

const schedule = (s: Setup, settledUpTo?: string) => s.rent.generate("TNT-0001", "u", "k1", { settledUpTo });
const pay = (s: Setup, amount: number, allocations?: { installmentId: string; amount: number }[]) =>
    s.rent.receive("TNT-0001", "u", "k1", { receivedOn: TODAY, amount, method: "CASH", allocations });
const idOf = (s: Setup, n: number) => s.prisma.rentInstallment.rows.find((r) => r.number === n)!.id;

async function receiveCheque(s: Setup, installmentNumber: number, amount = 9000, chequeNumber = `10${installmentNumber}`) {
    await s.cheques.receive("TNT-0001", "u", "k1", { receivedOn: "2026-09-01", bankName: "QNB", drawerName: "Ahmed", cheques: [{ chequeNumber, amount, chequeDate: "2026-12-01", installmentNumber }] });
    return s.prisma.rentCheque.rows.find((c) => c.chequeNumber === chequeNumber)!.id;
}
async function clearCheque(s: Setup, id: string) {
    await s.cheques.deposit("TNT-0001", "u", id, { depositedOn: "2026-12-01" });
    return s.cheques.clear("TNT-0001", "u", id, { clearedOn: "2026-12-03" });
}

// ---------- Schedule ----------

describe("rent schedule of a lease", () => {
    it("is generated once, after the lock", async () => {
        const s = setup();
        await expect(schedule(s)).resolves.toMatchObject({ count: 12, settled: 0 });
        expect(s.log.indexOf("lock")).toBeLessThan(s.log.indexOf("installment.create"));
        await expect(schedule(s)).rejects.toThrow("already has a rent schedule");
    });

    it("waives what was settled before the system", async () => {
        const s = setup();
        await expect(schedule(s, "2026-11-01")).resolves.toMatchObject({ settled: 3 });
        expect([1, 3, 4].map((n) => s.prisma.rentInstallment.rows[n - 1].status)).toEqual(["WAIVED", "WAIVED", "DUE"]);
        const view = await s.rent.ofLease("TNT-0001", "u", "k1");
        expect(view.totals).toMatchObject({ billed: 81000, overdue: 9000, overdueCount: 1 });
        await expect(schedule(setup(), "2026-12-15")).rejects.toBeInstanceOf(BadRequestException);
    });

    it("links cheques received while the lease was only signed — they can't be deposited before", async () => {
        const s = setup({ contract: { status: "SIGNED" } });
        const id = await receiveCheque(s, 2);
        await expect(s.cheques.deposit("TNT-0001", "u", id, { depositedOn: TODAY })).rejects.toThrow("hasn't started yet");
        await expect(receiveCheque(s, 13)).rejects.toThrow("there is no number 13");
        await s.ledger.generate(s.tx, s.contract as never, { userId: "u", name: "Admin" });
        expect(s.prisma.rentCheque.rows[0].installmentId).toBe(idOf(s, 2));
    });
});

// ---------- Payments ----------

describe("payments", () => {
    it("pays the oldest first and gives a receipt", async () => {
        const s = setup();
        await schedule(s);
        await expect(pay(s, 12000)).resolves.toMatchObject({ receiptCode: "RCPT-000001" });
        expect([s.show(1), s.show(2), s.show(3)]).toEqual(["PAID 9000", "PART_PAID 3000", "DUE 0"]);
        expect(s.audit.log).toHaveBeenLastCalledWith(s.prisma, expect.objectContaining({ action: "CREATE", entityType: "rent-payment", entityCode: "RCPT-000001", places: [{ buildingId: "b1", unitId: "unit-1" }] }));
        await expect(pay(s, 200000)).rejects.toThrow("is still to pay on this lease");
    });

    it("follows a typed split", async () => {
        const s = setup();
        await schedule(s);
        await pay(s, 9000, [{ installmentId: idOf(s, 4), amount: 9000 }]);
        expect([s.show(1), s.show(4)]).toEqual(["DUE 0", "PAID 9000"]);
        await expect(pay(s, 9000, [{ installmentId: idOf(s, 1), amount: 8000 }])).rejects.toBeInstanceOf(BadRequestException);
    });

    it("a void reverses with negative rows; a second void → 409", async () => {
        const s = setup();
        await schedule(s);
        const { id } = await pay(s, 12000);
        await s.rent.voidPayment("TNT-0001", "u", id, { reason: REASON });
        expect([s.show(1), s.show(2)]).toEqual(["DUE 0", "DUE 0"]);
        expect(s.prisma.rentAllocation.rows.map((a) => a.amount)).toEqual([9000, 3000, -9000, -3000]);
        await expect(s.rent.voidPayment("TNT-0001", "u", id, { reason: REASON })).rejects.toBeInstanceOf(ConflictException);
    });

    it("waives the rest of an installment", async () => {
        const s = setup();
        await schedule(s);
        await pay(s, 4000);
        await s.rent.waive("TNT-0001", "u", idOf(s, 1), { reason: "Agreed with the landlord" });
        expect(s.show(1)).toBe("WAIVED 4000");
        await expect(s.rent.waive("TNT-0001", "u", idOf(s, 1), { reason: "Agreed with the landlord" })).rejects.toBeInstanceOf(ConflictException);
    });
});

// ---------- Cheques ----------

describe("cheques", () => {
    it("cleared = a payment of its installment", async () => {
        const s = setup();
        await schedule(s);
        const id = await receiveCheque(s, 4);
        await expect(clearCheque(s, id)).resolves.toMatchObject({ receiptCode: "RCPT-000001", credit: 0 });
        expect([s.show(1), s.show(4)]).toEqual(["DUE 0", "PAID 9000"]); // its own installment, not the oldest
        const paymentId = s.prisma.rentPayment.rows[0].id;
        await expect(s.rent.voidPayment("TNT-0001", "u", paymentId, { reason: REASON })).rejects.toThrow("mark the cheque as bounced");
    });

    it("bounced after clearing → due again, with the default bank charge; replaced by a new one", async () => {
        const s = setup();
        await schedule(s);
        const id = await receiveCheque(s, 4);
        await clearCheque(s, id);
        await s.cheques.bounce("TNT-0001", "u", id, { bouncedOn: "2026-12-10", reason: "Insufficient funds" });
        expect(s.show(4)).toBe("DUE 0");
        expect(s.prisma.rentPayment.rows[0].status).toBe("VOIDED");
        expect(s.prisma.rentCheque.rows[0]).toMatchObject({ status: "BOUNCED", bankCharge: 150 });

        await s.cheques.replace("TNT-0001", "u", id, { receivedOn: TODAY, chequeNumber: "999", bankName: "QNB", drawerName: "Ahmed", amount: 9000, chequeDate: "2026-12-20" });
        expect(s.prisma.rentCheque.rows.map((c) => c.status)).toEqual(["REPLACED", "RECEIVED"]);
        expect(s.prisma.rentCheque.rows[1]).toMatchObject({ replacesId: id, installmentNumber: 4 });
        await expect(receiveCheque(s, 5, 9000, "999")).rejects.toThrow("already in the register");
    });

    it("keeps what is left over as tenant credit, applied later", async () => {
        const s = setup();
        await schedule(s);
        await pay(s, 9000 * 11); // only installment 12 is open
        const id = await receiveCheque(s, 12, 10000);
        await expect(clearCheque(s, id)).resolves.toMatchObject({ credit: 1000 });
        expect((await s.rent.ofLease("TNT-0001", "u", "k1")).totals.credit).toBe(1000);
        const chequePayment = s.prisma.rentPayment.rows[1].id;
        await expect(s.rent.applyCredit("TNT-0001", "u", chequePayment, {})).rejects.toThrow("no open installment");
        await s.rent.voidPayment("TNT-0001", "u", s.prisma.rentPayment.rows[0].id, { reason: REASON });
        await s.rent.applyCredit("TNT-0001", "u", chequePayment, {});
        expect(s.show(1)).toBe("PART_PAID 1000");
    });

    it("isn't deposited when its installment is already paid", async () => {
        const s = setup();
        await schedule(s);
        const id = await receiveCheque(s, 1);
        await pay(s, 9000);
        await expect(s.cheques.deposit("TNT-0001", "u", id, { depositedOn: TODAY })).rejects.toThrow("return this cheque to the tenant");
        await s.cheques.returnToTenant("TNT-0001", "u", id, { returnedOn: TODAY });
        expect(s.prisma.rentCheque.rows[0].status).toBe("RETURNED_TO_TENANT");
    });

    it("can't clear before its date", async () => {
        const s = setup();
        await schedule(s);
        const id = await receiveCheque(s, 4);
        await s.cheques.deposit("TNT-0001", "u", id, { depositedOn: "2026-11-20" });
        await expect(s.cheques.clear("TNT-0001", "u", id, { clearedOn: "2026-11-25" })).rejects.toBeInstanceOf(BadRequestException);
    });
});

// ---------- The lease ends ----------

describe("the lease ends", () => {
    it("cancels what is due later; money already paid on it becomes credit", async () => {
        const s = setup();
        await schedule(s);
        await pay(s, 9000 * 5); // September … January
        await receiveCheque(s, 7);
        const closed = await s.ledger.closeWithContract(s.tx, "k1", "2026-12-14", { userId: "u", name: "Admin" });
        expect(closed).toEqual({ cancelled: 8, credit: 9000, chequesToReturn: 1 });
        expect([s.show(4), s.show(5), s.show(12)]).toEqual(["PAID 9000", "CANCELLED 0", "CANCELLED 0"]);
    });
});

// ---------- Deposits ----------

describe("security deposit", () => {
    const take = (s: Setup, amount: number) => s.deposits.receiveForLease("TNT-0001", "u", "k1", { receivedOn: TODAY, amount, method: "CASH" });

    it("takes only what is still due", async () => {
        const s = setup();
        await take(s, 5000);
        await expect(take(s, 5000)).rejects.toThrow("Only QAR 4,000.00 of the deposit is still due");
        await take(s, 4000);
        expect(s.prisma.deposit.rows[0].heldAmount).toBe(9000);
        await expect(take(s, 1)).rejects.toThrow("already held in full");
    });

    it("a wrong receipt is reversed once", async () => {
        const s = setup();
        await take(s, 5000);
        const entry = s.prisma.depositEntry.rows[0].id;
        await s.deposits.voidEntry("TNT-0001", "u", s.prisma.deposit.rows[0].id, entry, { reason: REASON });
        expect(s.prisma.deposit.rows[0].heldAmount).toBe(0);
        await expect(s.deposits.voidEntry("TNT-0001", "u", s.prisma.deposit.rows[0].id, entry, { reason: REASON })).rejects.toThrow("already voided");
    });

    it("is settled after the lease ended: four-eyes, unpaid rent pays the installment, nothing stays held", async () => {
        const s = setup();
        await schedule(s, "2026-11-01"); // only December (due 1 Dec) is open by today
        await take(s, 9000);
        const depositId = s.prisma.deposit.rows[0].id;
        const ask = (amount: number) => s.deposits.requestSettlement("TNT-0001", "u", depositId, { deductions: [{ kind: "UNPAID_RENT", amount, reason: "December rent" }, { kind: "DAMAGE", amount: 500, reason: "Broken door" }] });
        await expect(ask(1000)).rejects.toThrow("still running");

        await s.ledger.closeWithContract(s.tx, "k1", TODAY, { userId: "u", name: "Admin" });
        s.contract.status = "TERMINATED";
        await expect(ask(8600)).rejects.toThrow("more than the deposit held");
        const { id } = await ask(8000);
        await expect(ask(1000)).rejects.toThrow("already waiting");

        await expect(s.deposits.approveSettlement("TNT-0001", "u", id, {})).rejects.toBeInstanceOf(ForbiddenException);
        await expect(s.deposits.payOut("TNT-0001", "u", id, { refundedOn: TODAY, method: "CASH" })).rejects.toThrow("must approve");
        s.user.id = "u-other";
        await s.deposits.approveSettlement("TNT-0001", "u", id, {});
        await s.deposits.payOut("TNT-0001", "u", id, { refundedOn: TODAY, method: "BANK_TRANSFER", reference: "TRX-1" });

        expect(s.prisma.deposit.rows[0]).toMatchObject({ heldAmount: 0, status: "SETTLED" });
        expect(s.prisma.depositEntry.rows.map((e) => [e.type, e.amount])).toEqual([["RECEIVED", 9000], ["DEDUCTED", -8000], ["DEDUCTED", -500], ["REFUNDED", -500]]);
        expect(s.show(4)).toBe("PART_PAID 8000");
        expect(s.prisma.rentPayment.rows[0]).toMatchObject({ method: "DEPOSIT", amount: 8000 });
        expect(s.prisma.rentReceipt.rows).toHaveLength(1); // the deposit receipt only
        await expect(s.deposits.payOut("TNT-0001", "u", id, { refundedOn: TODAY, method: "CASH" })).rejects.toThrow("already closed");
    });

    it("a renewal takes over what the old lease holds (once)", async () => {
        const s = setup();
        await take(s, 9000);
        const move = () => s.deposits.moveFromRenewed(s.tx, { id: "k1", code: "LSE-000001" }, { id: "k2", code: "LSE-000002" }, TODAY, { userId: "u", name: "Admin" });
        await expect(move()).resolves.toBe(9000);
        expect(s.prisma.deposit.rows.map((x) => [x.contractId, x.heldAmount, x.status])).toEqual([["k1", 0, "MOVED"], ["k2", 9000, "HELD"]]);
        await expect(move()).resolves.toBe(0);
    });
});

// ---------- Facility block for overdue rent (Step 40) ----------

// Rent due 1 Sep, 1 Oct, 1 Nov and 1 Dec; today 14 Dec → the first three are more than 30 days late
describe("facility block for overdue rent", () => {
    const lastAudit = (s: Setup) => s.audit.log.mock.lastCall![1] as { summary: string; changes?: { bookingsBlocked?: unknown } };

    it("is set with the schedule, cleared by the payment and back after the void — in the write's own audit row", async () => {
        const s = setup();
        await schedule(s);
        expect(s.blocks()).toEqual(["ARREARS"]);
        await pay(s, 18000); // September + October: November is still late
        expect(s.blocks()).toEqual(["ARREARS"]);
        expect(lastAudit(s).changes).toEqual({});

        const calls = s.audit.log.mock.calls.length;
        const { id } = await pay(s, 9000);
        expect(s.blocks()).toEqual([]);
        expect(s.audit.log.mock.calls.length).toBe(calls + 1);
        expect(lastAudit(s).summary).toMatch(/bookings allowed again$/);

        await s.rent.voidPayment("TNT-0001", "u", id, { reason: REASON });
        expect(s.blocks()).toEqual(["ARREARS"]);
        expect(lastAudit(s).changes).toMatchObject({ bookingsBlocked: { from: null, to: expect.stringContaining("Rent overdue") } });
    });

    it("follows a cheque: cleared → allowed, bounced → blocked again", async () => {
        const s = setup();
        await schedule(s, "2026-10-01"); // only November is old
        const id = await receiveCheque(s, 3);
        await clearCheque(s, id);
        expect(s.blocks()).toEqual([]);
        await s.cheques.bounce("TNT-0001", "u", id, { bouncedOn: "2026-12-10", reason: "Insufficient funds" });
        expect(s.blocks()).toEqual(["ARREARS"]);
    });

    it("is cleared by a waive and by the end of the lease", async () => {
        const s = setup();
        await schedule(s, "2026-10-01");
        await s.rent.waive("TNT-0001", "u", idOf(s, 3), { reason: "Agreed with the landlord" });
        expect(s.blocks()).toEqual([]);

        const ended = setup();
        await schedule(ended);
        ended.contract.status = "TERMINATED";
        // The real query asks for ACTIVE leases; the in-memory one reads the status too
        await expect(ended.restriction.sync(ended.tx, "k1")).resolves.toBe("cleared");
    });

    it("never touches a MANUAL block", async () => {
        const s = setup();
        await s.prisma.unitRestriction.create({ data: { unitId: "unit-1", companyId: "c1", kind: "FACILITY_BOOKING", source: "MANUAL", reason: "Damage" } });
        await schedule(s);
        expect(s.blocks()).toEqual(["MANUAL", "ARREARS"]);
        await pay(s, 36000);
        expect(s.blocks()).toEqual(["MANUAL"]);
    });

    it("the hourly job sets it once, writes no audit row without a change, and clears it when the setting or module is off", async () => {
        const s = setup();
        await schedule(s);
        s.prisma.unitRestriction.rows.length = 0; // as if the days had just passed
        const before = s.audit.log.mock.calls.length;
        await expect(s.restriction.runAll()).resolves.toEqual({ blocked: 1, cleared: 0 });
        await expect(s.restriction.runAll()).resolves.toEqual({ blocked: 0, cleared: 0 });
        expect(s.audit.log.mock.calls.length).toBe(before + 1);
        expect(s.audit.log).toHaveBeenLastCalledWith(s.prisma, expect.objectContaining({ actor: expect.objectContaining({ type: "SYSTEM" }), companyId: "c1", entityCode: "U-0301" }));

        s.setting.restrictOnArrears = false;
        await expect(s.restriction.runAll()).resolves.toEqual({ blocked: 0, cleared: 1 });
        s.setting.restrictOnArrears = true;
        await s.restriction.runAll();
        s.module.active = false;
        await expect(s.restriction.runAll()).resolves.toEqual({ blocked: 0, cleared: 1 });
    });

    it("still counts the rent of the lease that was renewed", async () => {
        const s = setup();
        await schedule(s);
        s.contract.status = "RENEWED";
        s.prisma.contract.rows.push({ ...s.contract, id: "k2", code: "LSE-000002", status: "ACTIVE", renewalOfId: "k1" } as unknown as Row);
        await expect(s.restriction.sync(s.tx, "k1")).resolves.toBeNull(); // stays blocked
        expect(s.blocks()).toEqual(["ARREARS"]);
        await pay(s, 27000);
        expect(s.blocks()).toEqual([]);
    });
});
