/**
 * File: src/leasing/rent/rent-ledger.service.ts
 * Purpose: The ONLY place that changes rent money (Step 39, like StockService for parts). Every write runs in the CALLER's
 *          transaction, after lockContract():
 *          - generate: the installments of an activated lease (rent-schedule.ts) + links the cheques received before it
 *          - pay: a payment, its allocations and its receipt (RCPT-000001) · allocate: more of a payment (tenant credit)
 *          - release / voidPayment: reversals = new NEGATIVE allocation rows; nothing is edited or deleted
 *          - waive, closeWithContract (the lease ended: later installments are cancelled, what was paid on them becomes
 *            tenant credit)
 *          paidAmount / status of an installment change only here, together with the allocation rows.
 *          Queries run one after another (one connection per transaction). Audit rows are written by the calling service
 *          (ONE per write). findLease() = a tenant lease in the user's scope (404), used by every rent service.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { ContractStatus, Prisma, RentPaymentMethod } from "../../generated/prisma/client.js";
import type { Actor } from "../../auth/data-scope.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { contractScopeFilter, nextLeasingCode, plain, toDateCol, toNum, type Tx } from "../leasing-scope.js";
import type { AllocationLine, OpenInstallment } from "./allocation.js";
import { balanceOf, installmentStatus, OPEN_INSTALLMENT_STATUSES } from "./arrears-rules.js";
import { fromCents, sumCents, sumMoney, toCents } from "./money.js";
import { rentSchedule, type ScheduleTerms } from "./rent-schedule.js";

export type Who = { userId: string | null; name: string };

// What the rent services need from a lease
export const LEASE_SELECT = {
    id: true,
    companyId: true,
    code: true,
    kind: true,
    status: true,
    buildingId: true,
    startDate: true,
    endDate: true,
    endedOn: true,
    monthlyRent: true,
    paymentFrequency: true,
    chequeCount: true,
    depositAmount: true,
    freeMonths: true,
    renewalOfId: true,
    building: { select: { id: true, code: true, name: true } },
    tenantParty: { select: { id: true, name: true } },
    units: { select: { unit: { select: { id: true, number: true } } } },
} satisfies Prisma.ContractSelect;
export type LeaseRow = Prisma.ContractGetPayload<{ select: typeof LEASE_SELECT }>;

// Audit / timeline helpers of a lease
export const placesOfLease = (l: { buildingId: string; units: { unit: { id: string } }[] }) => l.units.map((u) => ({ buildingId: l.buildingId, unitId: u.unit.id }));
export const unitOf = (l: { units: { unit: { number: string } }[] }) => l.units.map((u) => u.unit.number).join(", ");

// The fields the schedule is made from (a ContractRow has them too)
export type LeaseTerms = Pick<LeaseRow, "id" | "companyId" | "startDate" | "endDate" | "monthlyRent" | "paymentFrequency" | "freeMonths">;

export const termsOfLease = (l: Omit<LeaseTerms, "id" | "companyId">): ScheduleTerms => ({
    startDate: plain(l.startDate)!,
    endDate: plain(l.endDate)!,
    monthlyRent: toNum(l.monthlyRent) ?? 0,
    paymentFrequency: l.paymentFrequency ?? "MONTHLY",
    freeMonths: l.freeMonths,
});

@Injectable()
export class RentLedgerService {
    constructor(private readonly prisma: PrismaService) { }

    // ---------- Reads ----------

    // A tenant lease in scope (404); management agreements have no rent schedule (400)
    async findLease(companyCode: string, actor: Actor, id: string): Promise<LeaseRow> {
        const lease = await this.prisma.contract.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, contractScopeFilter(actor.scope)] }, select: LEASE_SELECT });
        if (!lease) throw new NotFoundException("Contract not found");
        if (lease.kind !== "TENANT_LEASE") throw new BadRequestException(`${lease.code} is a management agreement — rent is tracked on tenant leases`);
        return lease;
    }

    // The status now, after the lock (it may have changed since the lease was read)
    async statusNow(tx: Tx, contractId: string): Promise<ContractStatus> {
        return (await tx.contract.findUniqueOrThrow({ where: { id: contractId }, select: { status: true } })).status;
    }

    // Installments still to pay, oldest first
    async openInstallments(db: Tx | PrismaService, contractId: string): Promise<OpenInstallment[]> {
        const rows = await db.rentInstallment.findMany({ where: { contractId, status: { in: OPEN_INSTALLMENT_STATUSES } }, orderBy: [{ dueDate: "asc" }, { number: "asc" }] });
        return rows.map((i) => ({ id: i.id, number: i.number, dueDate: plain(i.dueDate)!, balance: balanceOf(i) }));
    }

    // Rent the tenant owes today (due installments still to pay) — the limit of an "unpaid rent" deduction
    async rentOwed(db: Tx | PrismaService, contractId: string, today: string): Promise<number> {
        const open = await this.openInstallments(db, contractId);
        return sumMoney(open.filter((i) => i.dueDate <= today).map((i) => i.balance));
    }

    // ---------- Schedule ----------

    // Creates the installments once (a second time → 409; the unique index backs it up) and links waiting cheques
    async generate(tx: Tx, lease: LeaseTerms, actor: Who, settledUpTo?: string | null): Promise<{ count: number; settled: number }> {
        const exists = await tx.rentInstallment.count({ where: { contractId: lease.id } });
        if (exists) throw new ConflictException("This lease already has a rent schedule");
        const rows = rentSchedule(termsOfLease(lease));
        const settled = (due: string) => !!settledUpTo && due <= settledUpTo;
        if (!rows.length) return { count: 0, settled: 0 };

        await tx.rentInstallment.createMany({
            data: rows.map((r) => ({
                companyId: lease.companyId,
                contractId: lease.id,
                number: r.number,
                periodStart: toDateCol(r.periodStart)!,
                periodEnd: toDateCol(r.periodEnd)!,
                dueDate: toDateCol(r.dueDate)!,
                amount: r.amount,
                ...(settled(r.dueDate)
                    ? { status: "WAIVED" as const, waivedAmount: r.amount, settledBefore: true, note: "Settled before the system", closedById: actor.userId, closedByName: actor.name }
                    : {}),
            })),
        });

        // Cheques taken while the lease was only signed: installment number → the real row
        const cheques = await tx.rentCheque.findMany({ where: { contractId: lease.id, installmentId: null }, select: { id: true, installmentNumber: true } });
        if (cheques.length) {
            const made = await tx.rentInstallment.findMany({ where: { contractId: lease.id }, select: { id: true, number: true } });
            for (const c of cheques) {
                const target = made.find((i) => i.number === c.installmentNumber);
                if (target) await tx.rentCheque.update({ where: { id: c.id }, data: { installmentId: target.id } });
            }
        }
        return { count: rows.length, settled: rows.filter((r) => settled(r.dueDate)).length };
    }

    // ---------- Payments ----------

    // A payment + its allocations + its receipt (method DEPOSIT = an internal transfer: no receipt)
    async pay(
        tx: Tx,
        lease: { id: string; companyId: string },
        input: { receivedOn: string; amount: number; method: RentPaymentMethod; reference?: string | null; notes?: string | null; chequeId?: string; settlementId?: string; payerName: string },
        lines: AllocationLine[],
        actor: Who,
    ): Promise<{ id: string; receipt: { id: string; code: string } | null }> {
        const payment = await tx.rentPayment.create({
            data: {
                companyId: lease.companyId,
                contractId: lease.id,
                receivedOn: toDateCol(input.receivedOn)!,
                amount: input.amount,
                method: input.method,
                reference: input.reference || null,
                notes: input.notes || null,
                chequeId: input.chequeId ?? null,
                settlementId: input.settlementId ?? null,
                recordedById: actor.userId,
                recordedByName: actor.name,
            },
            select: { id: true },
        });
        await this.allocate(tx, { id: payment.id, companyId: lease.companyId }, lines, actor);
        const receipt = input.method === "DEPOSIT" ? null : await this.receipt(tx, lease.companyId, { paymentId: payment.id }, input.payerName);
        return { id: payment.id, receipt };
    }

    // The next RCPT- number (a race → withCodeRetry around the caller's transaction)
    async receipt(tx: Tx, companyId: string, link: { paymentId: string } | { depositEntryId: string } | { ownerPaymentId: string }, payerName: string): Promise<{ id: string; code: string }> {
        const code = await nextLeasingCode((a) => tx.rentReceipt.findFirst(a), companyId, "RCPT-", 6);
        return tx.rentReceipt.create({ data: { companyId, code, payerName, ...link }, select: { id: true, code: true } });
    }

    // Adds allocation rows and updates the installments
    async allocate(tx: Tx, payment: { id: string; companyId: string }, lines: AllocationLine[], actor: Who) {
        for (const l of lines) {
            await tx.rentAllocation.create({ data: { companyId: payment.companyId, paymentId: payment.id, installmentId: l.installmentId, amount: l.amount, actorId: actor.userId, actorName: actor.name } });
            await this.changePaid(tx, l.installmentId, toCents(l.amount));
        }
    }

    // What a payment still has in hand (tenant credit): amount − its allocations
    async creditOf(db: Tx | PrismaService, payment: { id: string; amount: { toString(): string } }): Promise<number> {
        const rows = await db.rentAllocation.findMany({ where: { paymentId: payment.id }, select: { amount: true } });
        return fromCents(toCents(payment.amount) - sumCents(rows.map((r) => r.amount)));
    }

    // Takes back what is allocated (a whole payment, or everything on one installment) with negative rows; returns QAR
    async release(tx: Tx, of: { paymentId: string } | { installmentId: string }, reason: string, actor: Who): Promise<number> {
        const rows = await tx.rentAllocation.findMany({ where: of, orderBy: { at: "asc" } });
        // Net per payment + installment (some may be reversed already)
        const net = new Map<string, { companyId: string; paymentId: string; installmentId: string; cents: number }>();
        for (const r of rows) {
            const key = `${r.paymentId}:${r.installmentId}`;
            const before = net.get(key)?.cents ?? 0;
            net.set(key, { companyId: r.companyId, paymentId: r.paymentId, installmentId: r.installmentId, cents: before + toCents(r.amount) });
        }
        let total = 0;
        for (const n of net.values()) {
            if (n.cents <= 0) continue;
            await tx.rentAllocation.create({
                data: { companyId: n.companyId, paymentId: n.paymentId, installmentId: n.installmentId, amount: fromCents(-n.cents), note: reason, actorId: actor.userId, actorName: actor.name },
            });
            await this.changePaid(tx, n.installmentId, -n.cents);
            total += n.cents;
        }
        return fromCents(total);
    }

    // ACTIVE → VOIDED: the installments are due again (a second void → 409)
    async voidPayment(tx: Tx, paymentId: string, reason: string, actor: Who) {
        const moved = await tx.rentPayment.updateMany({
            where: { id: paymentId, status: "ACTIVE" },
            data: { status: "VOIDED", voidReason: reason, voidedById: actor.userId, voidedByName: actor.name, voidedAt: new Date() },
        });
        if (moved.count === 0) throw new ConflictException("This payment is already voided");
        await this.release(tx, { paymentId }, reason, actor);
    }

    // ---------- Closing installments ----------

    // The rest of one installment is given up (reason); what was paid stays
    async waive(tx: Tx, installmentId: string, reason: string, actor: Who): Promise<number> {
        const i = await tx.rentInstallment.findUniqueOrThrow({ where: { id: installmentId } });
        if (!OPEN_INSTALLMENT_STATUSES.includes(i.status)) throw new ConflictException(`Installment ${i.number} is not open any more`);
        const balance = balanceOf(i);
        await tx.rentInstallment.update({
            where: { id: i.id },
            data: { waivedAmount: fromCents(toCents(i.waivedAmount) + toCents(balance)), status: "WAIVED", note: reason, closedById: actor.userId, closedByName: actor.name },
        });
        return balance;
    }

    // The lease ended: installments due AFTER the end day are cancelled; money already on them becomes tenant credit. The
    // period that is running on the end day stays due in full (the office can waive it).
    async closeWithContract(tx: Tx, contractId: string, endedOn: string, actor: Who): Promise<{ cancelled: number; credit: number; chequesToReturn: number }> {
        const later = await tx.rentInstallment.findMany({
            where: { contractId, dueDate: { gt: toDateCol(endedOn)! }, status: { in: ["DUE", "PART_PAID", "PAID"] } },
            select: { id: true },
            orderBy: { number: "asc" },
        });
        const note = `The lease ended on ${endedOn}`;
        let credit = 0;
        for (const i of later) {
            credit += toCents(await this.release(tx, { installmentId: i.id }, note, actor));
            await tx.rentInstallment.update({ where: { id: i.id }, data: { status: "CANCELLED", note, closedById: actor.userId, closedByName: actor.name } });
        }
        const chequesToReturn = later.length ? await tx.rentCheque.count({ where: { contractId, status: "RECEIVED", installmentId: { in: later.map((i) => i.id) } } }) : 0;
        return { cancelled: later.length, credit: fromCents(credit), chequesToReturn };
    }

    // ---------- Private ----------

    // paidAmount ± cents and the status the amounts say; conditional on the old amount (never below 0 or above the amount)
    private async changePaid(tx: Tx, installmentId: string, cents: number) {
        const i = await tx.rentInstallment.findUniqueOrThrow({ where: { id: installmentId } });
        if (i.status === "CANCELLED") throw new ConflictException(`Installment ${i.number} was cancelled`);
        const paid = toCents(i.paidAmount) + cents;
        if (paid < 0 || paid + toCents(i.waivedAmount) > toCents(i.amount)) throw new ConflictException(`Installment ${i.number} was just changed — reload and try again`);
        const paidAmount = fromCents(paid);
        const moved = await tx.rentInstallment.updateMany({
            where: { id: i.id, paidAmount: i.paidAmount, status: i.status },
            data: { paidAmount, status: installmentStatus({ amount: i.amount, paidAmount, waivedAmount: i.waivedAmount }) },
        });
        if (moved.count === 0) throw new ConflictException(`Installment ${i.number} was just changed — reload and try again`);
    }
}
