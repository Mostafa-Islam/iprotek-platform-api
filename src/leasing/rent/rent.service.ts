/**
 * File: src/leasing/rent/rent.service.ts
 * Purpose: Rent collection (Step 39): the installments list (/rent), the money of one lease (schedule, payments, cheques,
 *          deposit), and the office actions. Rules: rent-schedule.ts, arrears-rules.ts, allocation.ts; the money itself
 *          moves only in RentLedgerService.
 *          - generate: once, for an ACTIVE lease without a schedule (leases from before Step 39 / onboarding); "settled before
 *            the system up to <date>" → those installments are WAIVED (never billed, never late)
 *          - payment: oldest installment first, or a split that adds up (400); never more than the lease still owes (400)
 *          - credit: what a payment has left over (a cleared cheque, or a cancelled installment) → applied later
 *          - void (rent.approve, reason): the allocations are reversed. A cheque's payment is reversed by marking the cheque
 *            bounced; rent taken from a deposit belongs to its settlement (409)
 *          - waive (rent.approve, reason) the rest of one installment
 *          - receipt + tenant statement (print pages); amounts in English words (amount-in-words.ts)
 *          Every write: lock the lease, ONE audit row with places, a RENT timeline line. Scope through the lease (404).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import { withCodeRetry } from "../../common/codes.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { LIVE_CHEQUE_STATUSES } from "../cheques/cheque-status.js";
import { CHEQUE_INCLUDE, toChequeRow } from "../cheques/cheques.service.js";
import { DepositsService } from "../deposits/deposits.service.js";
import { addEvent, plain, toNum } from "../leasing-scope.js";
import type { ReasonDto } from "../leasing.schema.js";
import { allocateOldestFirst, splitProblem, type AllocationLine, type OpenInstallment } from "./allocation.js";
import { amountInWords } from "./amount-in-words.js";
import { ArrearsRestrictionService, blockChanges, blockText } from "./arrears-restriction.service.js";
import { arrearsInfo, balanceOf, OPEN_INSTALLMENT_STATUSES } from "./arrears-rules.js";
import { fromCents, qar, sumCents, sumMoney, toCents } from "./money.js";
import { LEASE_SELECT, placesOfLease, RentLedgerService, termsOfLease, unitOf } from "./rent-ledger.service.js";
import { rentSchedule, suggestCheques } from "./rent-schedule.js";
import { depositScope, installmentListWhere, installmentScope, lockContract, paymentScope } from "./rent-scope.js";
import type { ApplyCreditDto, GenerateScheduleDto, PaymentDto, RentFilterDto } from "./rent.schema.js";
import { statementLines } from "./statement.js";

// Rows of the collections list (more → "first 1,000 of N"; the totals count everything)
const MAX_ROWS = 1_000;

export const METHOD_LABEL: Record<string, string> = { CASH: "Cash", BANK_TRANSFER: "Bank transfer", CHEQUE: "Cheque", CARD: "Card", DEPOSIT: "From the security deposit" };

const INSTALLMENT_INCLUDE = { contract: { select: LEASE_SELECT } } satisfies Prisma.RentInstallmentInclude;

@Injectable()
export class RentService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly ledger: RentLedgerService,
        private readonly deposits: DepositsService,
        private readonly restriction: ArrearsRestrictionService, // Step 40: facility block for overdue rent
    ) { }

    // ---------- Reads ----------

    // The collections list (due this month, overdue + aging…) with totals of the whole filter
    async findAll(companyCode: string, userId: string, filter: RentFilterDto) {
        const actor = await this.scopes.actor(userId);
        const { today, graceDays } = await this.clock(companyCode);
        const where: Prisma.RentInstallmentWhereInput = { AND: [{ company: { code: companyCode } }, installmentScope(actor.scope), ...installmentListWhere(filter, today, graceDays)] };
        const rows = await this.prisma.rentInstallment.findMany({ where, include: INSTALLMENT_INCLUDE, orderBy: [{ dueDate: "asc" }, { id: "asc" }], take: MAX_ROWS });
        const sums = await this.prisma.rentInstallment.aggregate({ where, _count: true, _sum: { amount: true, paidAmount: true, waivedAmount: true } });
        return {
            rows: rows.map((i) => ({
                ...installmentRow(i, today, graceDays),
                contractId: i.contractId,
                contractCode: i.contract.code,
                tenantName: i.contract.tenantParty?.name ?? "",
                unitNumber: unitOf(i.contract),
                buildingId: i.contract.building.id,
                buildingName: i.contract.building.name,
            })),
            totals: {
                count: sums._count,
                amount: toNum(sums._sum.amount) ?? 0,
                paid: toNum(sums._sum.paidAmount) ?? 0,
                // Views never hold cancelled installments; "all" does → counted without them there
                balance: filter.view ? fromCents(toCents(sums._sum.amount) - toCents(sums._sum.paidAmount) - toCents(sums._sum.waivedAmount)) : await this.openBalance(where),
            },
            graceDays,
        };
    }

    // Everything about the money of one lease (the Schedule / Cheques / Payments tabs and the deposit card)
    async ofLease(companyCode: string, userId: string, contractId: string) {
        const actor = await this.scopes.actor(userId);
        const lease = await this.ledger.findLease(companyCode, actor, contractId);
        const { today, graceDays } = await this.clock(companyCode);
        const [installments, payments, cheques] = await Promise.all([
            this.prisma.rentInstallment.findMany({ where: { contractId }, orderBy: { number: "asc" } }),
            this.prisma.rentPayment.findMany({
                where: { contractId },
                orderBy: [{ receivedOn: "desc" }, { createdAt: "desc" }],
                include: { receipt: { select: { id: true, code: true } }, allocations: { select: { amount: true, installmentId: true } } },
            }),
            this.prisma.rentCheque.findMany({ where: { contractId }, include: CHEQUE_INCLUDE, orderBy: [{ chequeDate: "asc" }, { chequeNumber: "asc" }] }),
        ]);

        const rows = installments.map((i) => installmentRow(i, today, graceDays));
        const numberOf = new Map(installments.map((i) => [i.id, i.number]));
        // A signed lease: what the schedule will be (nothing is saved before activation)
        const preview = !rows.length && ["SIGNED", "ACTIVE"].includes(lease.status) ? rentSchedule(termsOfLease(lease)) : [];

        // Open installments without a live cheque → the rows of the "Receive cheques" form
        const live = cheques.filter((c) => LIVE_CHEQUE_STATUSES.includes(c.status));
        const covered = new Set(live.map((c) => c.installmentNumber));
        const open = rows.length
            ? rows.filter((r) => r.balance > 0).map((r) => ({ number: r.number, dueDate: r.dueDate, balance: r.balance }))
            : preview.map((r) => ({ number: r.number, dueDate: r.dueDate, balance: r.amount }));
        const paymentRows = payments.map((p) => {
            const net = new Map<string, number>();
            for (const a of p.allocations) net.set(a.installmentId, (net.get(a.installmentId) ?? 0) + toCents(a.amount));
            return {
                id: p.id,
                receivedOn: plain(p.receivedOn)!,
                amount: toNum(p.amount)!,
                method: p.method,
                reference: p.reference,
                notes: p.notes,
                status: p.status,
                voidReason: p.voidReason,
                recordedByName: p.recordedByName,
                receipt: p.receipt,
                allocations: [...net.entries()].filter(([, c]) => c > 0).map(([id, c]) => ({ installmentNumber: numberOf.get(id) ?? 0, amount: fromCents(c) })),
                credit: p.status === "ACTIVE" ? fromCents(toCents(p.amount) - sumCents(p.allocations.map((a) => a.amount))) : 0,
            };
        });

        const billed = rows.filter((r) => r.status !== "CANCELLED" && !r.settledBefore);
        return {
            contractId: lease.id,
            contractCode: lease.code,
            contractStatus: lease.status,
            tenantName: lease.tenantParty?.name ?? "",
            installments: rows,
            preview,
            canGenerate: lease.status === "ACTIVE" && !rows.length && preview.length > 0,
            canReceiveCheques: open.length > 0 && (rows.length > 0 || lease.status === "SIGNED"),
            chequeSuggestions: suggestCheques(open.filter((i) => !covered.has(i.number)), lease.chequeCount ?? 0, live.length),
            totals: {
                billed: sumMoney(billed.map((r) => r.amount)),
                paid: sumMoney(rows.map((r) => r.paid)),
                balance: sumMoney(rows.map((r) => r.balance)),
                overdue: sumMoney(rows.filter((r) => r.overdue).map((r) => r.balance)),
                overdueCount: rows.filter((r) => r.overdue).length,
                credit: sumMoney(paymentRows.map((p) => p.credit)),
            },
            payments: paymentRows,
            cheques: cheques.map(toChequeRow),
            deposit: await this.deposits.ofLease(lease, actor),
            settings: await this.settings.getSetting(companyCode, "rent"),
            today,
        };
    }

    // ---------- Schedule ----------

    async generate(companyCode: string, userId: string, contractId: string, dto: GenerateScheduleDto) {
        const actor = await this.scopes.actor(userId);
        const lease = await this.ledger.findLease(companyCode, actor, contractId);
        const { today } = await this.clock(companyCode);
        if (dto.settledUpTo && dto.settledUpTo > today) throw new BadRequestException("“Settled up to” can't be in the future");
        const made = await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, lease.id);
            if ((await this.ledger.statusNow(tx, lease.id)) !== "ACTIVE") throw new ConflictException("A schedule is generated for an active lease (a signed one gets it on activation)");
            const result = await this.ledger.generate(tx, lease, actor, dto.settledUpTo);
            const text = `Rent schedule generated: ${result.count} installment(s)${result.settled ? `, ${result.settled} settled before the system (up to ${dto.settledUpTo})` : ""}`;
            await addEvent(tx, lease.companyId, { contractId }, "RENT", text, actor);
            const block = await this.restriction.sync(tx, lease.id);
            await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.contract, entityId: lease.id, entityCode: lease.code, summary: `${lease.code}: ${text}${blockText(block)}`, changes: blockChanges(block), places: placesOfLease(lease) });
            return result;
        });
        return { ok: true, ...made };
    }

    // ---------- Payments ----------

    async receive(companyCode: string, userId: string, contractId: string, dto: PaymentDto) {
        const actor = await this.scopes.actor(userId);
        const lease = await this.ledger.findLease(companyCode, actor, contractId);
        const { today } = await this.clock(companyCode);
        if (dto.receivedOn > today) throw new BadRequestException("The payment date can't be in the future");
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                await lockContract(tx, lease.id);
                const open = await this.ledger.openInstallments(tx, lease.id);
                if (!open.length) throw new BadRequestException(`${lease.code} has no rent to pay`);
                const lines = this.split(dto.amount, dto.allocations, open);
                const payment = await this.ledger.pay(tx, lease, { ...dto, payerName: lease.tenantParty?.name ?? "Tenant" }, lines, actor);
                const text = `${qar(dto.amount)} received (${METHOD_LABEL[dto.method].toLowerCase()}) — receipt ${payment.receipt!.code}`;
                await addEvent(tx, lease.companyId, { contractId }, "RENT", text, actor);
                const block = await this.restriction.sync(tx, lease.id);
                await this.audit.log(tx, {
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.rentPayment,
                    entityId: payment.id,
                    entityCode: payment.receipt!.code,
                    summary: `${lease.code}: ${text}, installment(s) ${this.numbers(lines, open)}${blockText(block)}`,
                    changes: blockChanges(block),
                    places: placesOfLease(lease),
                });
                return { ok: true, id: payment.id, receiptId: payment.receipt!.id, receiptCode: payment.receipt!.code };
            }),
        );
    }

    // Tenant credit of one payment → other open installments (all of it, or a split)
    async applyCredit(companyCode: string, userId: string, paymentId: string, dto: ApplyCreditDto) {
        const actor = await this.scopes.actor(userId);
        const p = await this.findPayment(companyCode, actor.userId, paymentId);
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, p.contractId);
            const now = await tx.rentPayment.findUniqueOrThrow({ where: { id: paymentId } });
            const credit = now.status === "ACTIVE" ? await this.ledger.creditOf(tx, now) : 0;
            if (credit <= 0) throw new ConflictException("This payment has no credit left");
            const open = await this.ledger.openInstallments(tx, p.contractId);
            if (!open.length) throw new ConflictException("There is no open installment to pay with this credit");
            const typed = dto.allocations?.length ? dto.allocations : null;
            const problem = typed ? splitProblem(credit, typed, open, false) : null;
            if (problem) throw new BadRequestException(problem);
            const lines = typed ?? allocateOldestFirst(credit, open).lines;
            await this.ledger.allocate(tx, { id: paymentId, companyId: p.companyId }, lines, actor);
            const text = `Credit of ${qar(sumMoney(lines.map((l) => l.amount)))} applied to installment(s) ${this.numbers(lines, open)}`;
            await addEvent(tx, p.companyId, { contractId: p.contractId }, "RENT", text, actor);
            const block = await this.restriction.sync(tx, p.contractId);
            await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.rentPayment, entityId: p.id, entityCode: p.receipt?.code ?? p.contract.code, summary: `${p.contract.code}: ${text}${blockText(block)}`, changes: blockChanges(block), places: placesOfLease(p.contract) });
        });
        return { ok: true };
    }

    // A wrong payment: reversed, never edited
    async voidPayment(companyCode: string, userId: string, paymentId: string, dto: ReasonDto) {
        const actor = await this.scopes.actor(userId);
        const p = await this.findPayment(companyCode, actor.userId, paymentId);
        if (p.method === "CHEQUE") throw new ConflictException("This payment came from a cheque — mark the cheque as bounced instead");
        if (p.method === "DEPOSIT") throw new ConflictException("This rent was taken from the security deposit — it belongs to the deposit settlement");
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, p.contractId);
            await this.ledger.voidPayment(tx, paymentId, dto.reason, actor);
            const text = `Payment of ${qar(p.amount)} (${p.receipt?.code}) voided: ${dto.reason}`;
            await addEvent(tx, p.companyId, { contractId: p.contractId }, "RENT", text, actor);
            const block = await this.restriction.sync(tx, p.contractId);
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.rentPayment,
                entityId: p.id,
                entityCode: p.receipt?.code,
                summary: `${p.contract.code}: ${text}${blockText(block)}`,
                changes: { status: { from: "ACTIVE", to: "VOIDED" }, ...blockChanges(block) },
                places: placesOfLease(p.contract),
            });
        });
        return { ok: true };
    }

    // Gives up the rest of one installment
    async waive(companyCode: string, userId: string, installmentId: string, dto: ReasonDto) {
        const actor = await this.scopes.actor(userId);
        const i = await this.prisma.rentInstallment.findFirst({ where: { AND: [{ id: installmentId, company: { code: companyCode } }, installmentScope(actor.scope)] }, include: INSTALLMENT_INCLUDE });
        if (!i) throw new NotFoundException("Installment not found");
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, i.contractId);
            const waived = await this.ledger.waive(tx, installmentId, dto.reason, actor);
            const text = `${qar(waived)} of installment ${i.number} waived: ${dto.reason}`;
            await addEvent(tx, i.companyId, { contractId: i.contractId }, "RENT", text, actor);
            const block = await this.restriction.sync(tx, i.contractId);
            await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.contract, entityId: i.contractId, entityCode: i.contract.code, summary: `${i.contract.code}: ${text}${blockText(block)}`, changes: blockChanges(block), places: placesOfLease(i.contract) });
        });
        return { ok: true };
    }

    // ---------- Print pages ----------

    // One receipt: rent payment or deposit (voided ones print with a stamp)
    async receipt(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const r = await this.prisma.rentReceipt.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, { OR: [{ payment: { is: paymentScope(actor.scope) } }, { depositEntry: { is: { deposit: { is: depositScope(actor.scope) } } } }] }] },
            include: {
                payment: { include: { contract: { select: LEASE_SELECT }, cheque: { select: { chequeNumber: true, bankName: true } }, allocations: { select: { amount: true, installment: { select: { number: true, periodStart: true, periodEnd: true } } } } } },
                depositEntry: {
                    include: {
                        reversedBy: { select: { note: true } },
                        deposit: { include: { contract: { select: LEASE_SELECT }, offer: { select: { id: true, code: true, unit: { select: { number: true } }, building: { select: { name: true } } } } } },
                    },
                },
            },
        });
        if (!r) throw new NotFoundException("Receipt not found");

        const p = r.payment;
        const e = r.depositEntry;
        const lease = p?.contract ?? e?.deposit.contract ?? null;
        const offer = e?.deposit.offer ?? null;
        // What it paid (net of reversals), oldest period first
        const net = new Map<number, { number: number; periodStart: string; periodEnd: string; cents: number }>();
        for (const a of p?.allocations ?? []) {
            const i = a.installment;
            net.set(i.number, { number: i.number, periodStart: plain(i.periodStart)!, periodEnd: plain(i.periodEnd)!, cents: (net.get(i.number)?.cents ?? 0) + toCents(a.amount) });
        }
        const amount = toNum(p?.amount ?? e?.amount)!;
        return {
            id: r.id,
            code: r.code,
            kind: p ? ("RENT" as const) : e!.deposit.kind === "BOOKING" ? ("BOOKING_DEPOSIT" as const) : ("SECURITY_DEPOSIT" as const),
            company: await this.companyHeader(companyCode),
            payerName: r.payerName,
            date: plain(p?.receivedOn ?? e?.onDate)!,
            amount,
            amountInWords: amountInWords(amount),
            method: METHOD_LABEL[(p?.method ?? e?.method) as string],
            reference: p?.cheque ? `${p.cheque.chequeNumber} · ${p.cheque.bankName}` : (p?.reference ?? e?.reference ?? null),
            periods: [...net.values()].filter((n) => n.cents > 0).sort((a, b) => a.number - b.number).map(({ cents, ...n }) => ({ ...n, amount: fromCents(cents) })),
            contract: lease ? { id: lease.id, code: lease.code } : null,
            offer: offer ? { id: offer.id, code: offer.code } : null,
            unitNumber: lease ? unitOf(lease) : (offer?.unit.number ?? ""),
            buildingName: lease?.building.name ?? offer?.building.name ?? "",
            voided: p ? p.status === "VOIDED" : !!e?.reversedBy,
            voidReason: p?.voidReason ?? e?.reversedBy?.note ?? null,
            receivedByName: p?.recordedByName ?? e?.actorName ?? "",
            createdAt: r.createdAt,
        };
    }

    // Charges, payments and the running balance of one lease up to today
    async statement(companyCode: string, userId: string, contractId: string) {
        const actor = await this.scopes.actor(userId);
        const lease = await this.ledger.findLease(companyCode, actor, contractId);
        const { today } = await this.clock(companyCode);
        const installments = await this.prisma.rentInstallment.findMany({ where: { contractId }, orderBy: { number: "asc" } });
        const payments = await this.prisma.rentPayment.findMany({ where: { contractId }, orderBy: { receivedOn: "asc" }, include: { receipt: { select: { code: true } } } });
        const { lines, balance } = statementLines(
            installments.map((i) => ({ number: i.number, periodStart: plain(i.periodStart)!, periodEnd: plain(i.periodEnd)!, dueDate: plain(i.dueDate)!, amount: toNum(i.amount)!, waivedAmount: toNum(i.waivedAmount)!, status: i.status, settledBefore: i.settledBefore })),
            payments.map((p) => ({ receivedOn: plain(p.receivedOn)!, amount: toNum(p.amount)!, status: p.status, text: `Payment — ${METHOD_LABEL[p.method].toLowerCase()}${p.receipt ? ` (${p.receipt.code})` : ""}` })),
            today,
        );
        const deposit = await this.prisma.deposit.findUnique({ where: { contractId }, select: { heldAmount: true } });
        return {
            company: await this.companyHeader(companyCode),
            contract: { id: lease.id, code: lease.code, startDate: plain(lease.startDate)!, endDate: plain(lease.endDate)!, monthlyRent: toNum(lease.monthlyRent) },
            tenantName: lease.tenantParty?.name ?? "",
            unitNumber: unitOf(lease),
            buildingName: lease.building.name,
            today,
            lines,
            balance,
            depositHeld: toNum(deposit?.heldAmount) ?? 0,
        };
    }

    // ---------- Private ----------

    // Oldest first, or the office's split; the whole amount must find a place (400)
    private split(amount: number, typed: AllocationLine[] | null | undefined, open: OpenInstallment[]): AllocationLine[] {
        if (typed?.length) {
            const problem = splitProblem(amount, typed, open);
            if (problem) throw new BadRequestException(problem);
            return typed;
        }
        const { lines, left } = allocateOldestFirst(amount, open);
        if (left > 0) throw new BadRequestException(`Only ${qar(sumMoney(open.map((i) => i.balance)))} is still to pay on this lease`);
        return lines;
    }

    private numbers = (lines: AllocationLine[], open: OpenInstallment[]) => lines.map((l) => open.find((i) => i.id === l.installmentId)?.number).join(", ");

    private async findPayment(companyCode: string, userId: string, id: string) {
        const { scope } = await this.scopes.actor(userId);
        const p = await this.prisma.rentPayment.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, paymentScope(scope)] }, include: { contract: { select: LEASE_SELECT }, receipt: { select: { code: true } } } });
        if (!p) throw new NotFoundException("Payment not found");
        return p;
    }

    // Balance of the open installments only (the "all" list also holds cancelled ones)
    private async openBalance(where: Prisma.RentInstallmentWhereInput) {
        const { _sum: s } = await this.prisma.rentInstallment.aggregate({ where: { AND: [where, { status: { in: OPEN_INSTALLMENT_STATUSES } }] }, _sum: { amount: true, paidAmount: true, waivedAmount: true } });
        return fromCents(toCents(s.amount) - toCents(s.paidAmount) - toCents(s.waivedAmount));
    }

    // The header of printed pages: names, CR number, address, phone
    async companyHeader(companyCode: string) {
        const c = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { name: true, nameAr: true, crNumber: true, phone: true, city: true, zone: true, street: true, buildingNo: true } });
        const { companyDisplayName } = await this.settings.getSetting(companyCode, "general");
        const address = [c.buildingNo && `Building ${c.buildingNo}`, c.street && `Street ${c.street}`, c.zone && `Zone ${c.zone}`, c.city].filter(Boolean).join(", ");
        return { name: companyDisplayName || c.name, nameAr: c.nameAr, crNumber: c.crNumber, phone: c.phone, address: address || null };
    }

    private async clock(companyCode: string) {
        const { graceDays } = await this.settings.getSetting(companyCode, "rent");
        return { today: plain(await this.settings.companyToday(companyCode))!, graceDays };
    }
}

type InstallmentRow = Prisma.RentInstallmentGetPayload<object>;

// One installment with THE arrears info (the front end has no rent rule)
function installmentRow(i: InstallmentRow, today: string, graceDays: number) {
    const dueDate = plain(i.dueDate)!;
    const arrears = arrearsInfo({ status: i.status, dueDate }, today, graceDays);
    return {
        id: i.id,
        number: i.number,
        periodStart: plain(i.periodStart)!,
        periodEnd: plain(i.periodEnd)!,
        dueDate,
        amount: toNum(i.amount)!,
        paid: toNum(i.paidAmount)!,
        waived: toNum(i.waivedAmount)!,
        balance: balanceOf(i),
        status: i.status,
        settledBefore: i.settledBefore,
        note: i.note,
        ...arrears,
    };
}
