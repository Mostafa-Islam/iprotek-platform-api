/**
 * File: src/leasing/owner-billing/owner-invoices.service.ts
 * Purpose: Owner invoices (Step 40, #15; permissions owner-billing.*; scope through the management agreement → 404).
 *          - generate: a DRAFT per agreement whose period ends in the month and is over; safe to repeat (one live invoice per
 *            agreement + period — database unique; the others are answered as "skipped" with the reason)
 *          - a draft: extra works and notes by hand, the rest is automatic (owner-figures.service.ts); recalculate reads it again
 *          - issue: reads the figures again under the lock; a draft that is out of date → 409 (recalculate, look, issue)
 *          - payments: ledger rows with a receipt (the RCPT- sequence); a void = a new negative row. addPayment() is the ONLY
 *            place that changes paidAmount (the remittance uses it for its deduction)
 *          - cancel a draft / void an issued invoice without payments: its commissions are free for the next invoice
 *          Every write locks the agreement row first, is conditional (status + updatedAt → 409), and writes a timeline line on
 *          the agreement (OWNER_BILLING) + ONE audit row.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { OwnerPaymentMethod, Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService, type Actor, type DataScope } from "../../auth/data-scope.js";
import { withCodeRetry } from "../../common/codes.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { BILLABLE_COMMISSION_STATUSES } from "../commissions/commission-status.js";
import { addMonthsIso } from "../contracts/lease-rules.js";
import { addEvent, contractScopeFilter, nextLeasingCode, plain, toDateCol, toNum, type Tx } from "../leasing-scope.js";
import type { ReasonDto } from "../leasing.schema.js";
import { amountInWords } from "../rent/amount-in-words.js";
import { fromCents, qar, sumMoney, toCents } from "../rent/money.js";
import { RentLedgerService } from "../rent/rent-ledger.service.js";
import { lockContract } from "../rent/rent-scope.js";
import { RentService } from "../rent/rent.service.js";
import { billingPeriod, isFinished, lastFinishedPeriod, type Period } from "./billing-period.js";
import type { GenerateInvoicesDto, OwnerInvoiceFilterDto, OwnerPaymentDto, UpdateInvoiceDto } from "./owner-billing.schema.js";
import { AGREEMENT_SELECT, BILLABLE_AGREEMENT_STATUSES, datesOf, OwnerFiguresService, placesOfAgreement, sameFigures, type AutoLine, type Figures } from "./owner-figures.service.js";
import { invoiceMoveProblem, ISSUED_STATUSES, OWNER_INVOICE_STATUS_LABEL, paidStatus, UNPAID_STATUSES } from "./owner-invoice-status.js";

export const OWNER_METHOD_LABEL: Record<OwnerPaymentMethod, string> = { CASH: "Cash", BANK_TRANSFER: "Bank transfer", CHEQUE: "Cheque", CARD: "Card", DEDUCTION: "Deducted from the rent" };

export const INVOICE_INCLUDE = {
    agreement: { select: AGREEMENT_SELECT },
    lines: { orderBy: { sortOrder: "asc" } },
    payments: { orderBy: [{ paidOn: "asc" }, { at: "asc" }], include: { receipt: { select: { id: true, code: true } }, reversedBy: { select: { id: true, note: true } } } },
    remittances: { where: { voidedAt: null }, select: { id: true, amount: true, paidOn: true, deductedAmount: true } },
} satisfies Prisma.OwnerInvoiceInclude;
export type InvoiceRow = Prisma.OwnerInvoiceGetPayload<{ include: typeof INVOICE_INCLUDE }>;

type ExtraWork = { description: string; amount: number; reference: string | null };
type Skipped = { agreementCode: string; reason: string };

export const periodOf = (i: { periodStart: Date; periodEnd: Date }): Period => ({ start: plain(i.periodStart)!, end: plain(i.periodEnd)! });
export const periodText = (p: Period) => `${p.start} to ${p.end}`;
export const invoiceScope = (scope: DataScope): Prisma.OwnerInvoiceWhereInput => ({ agreement: { is: contractScopeFilter(scope) } });

// ONE "where" for the list, the statements, the dashboard and the reports
export function ownerInvoiceListWhere(filter: Partial<OwnerInvoiceFilterDto>): Prisma.OwnerInvoiceWhereInput[] {
    const search = filter.search;
    const first = filter.month ? `${filter.month}-01` : null;
    return [
        filter.view === "to-issue" ? { status: "DRAFT" } : filter.view === "unpaid" ? { status: { in: UNPAID_STATUSES } } : {},
        filter.status ? { status: { in: filter.status } } : {},
        filter.partyId ? { agreement: { is: { ownerPartyId: filter.partyId } } } : {},
        filter.agreementId ? { agreementId: filter.agreementId } : {},
        filter.buildingId ? { agreement: { is: { buildingId: filter.buildingId } } } : {},
        first ? { periodEnd: { gte: toDateCol(first)!, lt: toDateCol(addMonthsIso(first, 1))! } } : {},
        search
            ? {
                  OR: [
                      { code: { contains: search, mode: "insensitive" } },
                      { ownerName: { contains: search, mode: "insensitive" } },
                      { agreement: { is: { code: { contains: search, mode: "insensitive" } } } },
                  ],
              }
            : {},
    ];
}

@Injectable()
export class OwnerInvoicesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly figures: OwnerFiguresService,
        private readonly ledger: RentLedgerService, // the RCPT- receipt numbers
        private readonly rent: RentService, // the header of printed pages
    ) { }

    // ---------- Reads ----------

    async findAll(companyCode: string, userId: string, filter: OwnerInvoiceFilterDto) {
        const actor = await this.scopes.actor(userId);
        const rows = await this.prisma.ownerInvoice.findMany({
            where: { AND: [{ company: { code: companyCode } }, invoiceScope(actor.scope), ...ownerInvoiceListWhere(filter)] },
            include: INVOICE_INCLUDE,
            orderBy: [{ periodEnd: "desc" }, { code: "desc" }],
        });
        return rows.map(toInvoiceRow);
    }

    // Owners, buildings and agreements in scope; the month to generate next, and whose last finished period has no invoice yet
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const today = await this.today(companyCode);
        const agreements = await this.agreements(companyCode, actor);
        const live = await this.prisma.ownerInvoice.findMany({ where: { agreementId: { in: agreements.map((a) => a.id) }, closedAt: null }, select: { agreementId: true, periodStart: true } });
        const has = new Set(live.map((i) => `${i.agreementId}:${plain(i.periodStart)}`));
        const missing = agreements.flatMap((a) => {
            const p = lastFinishedPeriod(datesOf(a), today);
            return p && !has.has(`${a.id}:${p.start}`) ? [{ agreementId: a.id, agreementCode: a.code, ownerName: a.ownerParty.name, buildingName: a.building.name, periodStart: p.start, periodEnd: p.end }] : [];
        });
        const unique = <T extends { id: string }>(rows: T[]) => [...new Map(rows.map((r) => [r.id, r])).values()];
        return {
            owners: unique(agreements.map((a) => ({ id: a.ownerParty.id, code: a.ownerParty.code, name: a.ownerParty.name }))).sort((a, b) => a.name.localeCompare(b.name)),
            buildings: unique(agreements.map((a) => a.building)).sort((a, b) => a.code.localeCompare(b.code)),
            agreements: agreements.map((a) => ({ id: a.id, code: a.code, ownerId: a.ownerParty.id, ownerName: a.ownerParty.name, buildingName: a.building.name, frequency: a.paymentFrequency ?? "MONTHLY" })),
            suggestedMonth: addMonthsIso(`${today.slice(0, 7)}-01`, -1).slice(0, 7), // last month
            missing,
            today,
        };
    }

    // One invoice with its lines and payments (page + print); a draft also says whether its figures are out of date
    async findOne(companyCode: string, userId: string, id: string) {
        const { invoice } = await this.load(companyCode, userId, id);
        const now = invoice.status === "DRAFT" ? await this.figures.compute(this.prisma, invoice.agreement, periodOf(invoice), invoice.id) : null;
        const total = toNum(invoice.total)!;
        return {
            ...toInvoiceRow(invoice),
            company: await this.rent.companyHeader(companyCode),
            owner: { ...invoice.agreement.ownerParty, name: invoice.ownerName, nameAr: invoice.ownerNameAr },
            unitNumbers: invoice.agreement.units.map((u) => u.unit.number),
            feeType: invoice.feeType,
            feeValue: toNum(invoice.feeValue)!,
            notes: invoice.notes,
            lines: invoice.lines.map((l) => ({ id: l.id, kind: l.kind, description: l.description, amount: toNum(l.amount)!, reference: l.reference })),
            payments: invoice.payments.map(toPaymentRow),
            amountInWords: amountInWords(total),
            outOfDate: now ? !sameFigures(now, storedFigures(invoice)) : false,
            issuedByName: invoice.issuedByName,
            closeReason: invoice.closeReason,
            closedByName: invoice.closedByName,
            createdByName: invoice.createdByName,
            createdAt: invoice.createdAt,
        };
    }

    // The receipt of an owner payment (the same shape as a rent receipt)
    async receipt(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const r = await this.prisma.rentReceipt.findFirst({
            where: { id, company: { code: companyCode }, ownerPayment: { is: { invoice: { is: invoiceScope(actor.scope) } } } },
            include: { ownerPayment: { include: { reversedBy: { select: { note: true } }, invoice: { include: { agreement: { select: AGREEMENT_SELECT } } } } } },
        });
        if (!r?.ownerPayment) throw new NotFoundException("Receipt not found");
        const p = r.ownerPayment;
        const a = p.invoice.agreement;
        const amount = toNum(p.amount)!;
        return {
            id: r.id,
            code: r.code,
            kind: "OWNER_PAYMENT" as const,
            company: await this.rent.companyHeader(companyCode),
            payerName: r.payerName,
            date: plain(p.paidOn)!,
            amount,
            amountInWords: amountInWords(amount),
            method: OWNER_METHOD_LABEL[p.method],
            reference: p.reference,
            periods: [],
            contract: { id: a.id, code: a.code },
            offer: null,
            invoice: { id: p.invoice.id, code: p.invoice.code },
            unitNumber: a.units.map((u) => u.unit.number).join(", "),
            buildingName: a.building.name,
            voided: !!p.reversedBy,
            voidReason: p.reversedBy?.note ?? null,
            receivedByName: p.actorName,
            createdAt: r.createdAt,
        };
    }

    // ---------- Generate ----------

    async generate(companyCode: string, userId: string, dto: GenerateInvoicesDto) {
        const actor = await this.scopes.actor(userId);
        const today = await this.today(companyCode);
        const agreements = await this.agreements(companyCode, actor, dto.agreementIds);
        if (dto.agreementIds && agreements.length !== new Set(dto.agreementIds).size) throw new BadRequestException("Choose management agreements of your company that have started");

        const created: { id: string; code: string; agreementCode: string }[] = [];
        const skipped: Skipped[] = [];
        for (const a of agreements) {
            const period = billingPeriod(datesOf(a), dto.month);
            if (!period) {
                // Quarterly, not started yet…: only worth saying when this agreement was asked for
                if (dto.agreementIds) skipped.push({ agreementCode: a.code, reason: `No billing period ends in ${dto.month}` });
                continue;
            }
            if (!isFinished(period, today)) {
                skipped.push({ agreementCode: a.code, reason: `The period runs until ${period.end}` });
                continue;
            }
            // One transaction per agreement: one that fails doesn't lose the others' invoices
            const result = await withCodeRetry(() =>
                this.prisma.$transaction(async (tx) => {
                    await lockContract(tx, a.id);
                    const live = await tx.ownerInvoice.findFirst({ where: { agreementId: a.id, periodStart: toDateCol(period.start)!, closedAt: null }, select: { code: true } });
                    if (live) return { exists: live.code };
                    const code = await nextLeasingCode((x) => tx.ownerInvoice.findFirst(x), a.companyId, "OINV-", 6);
                    const invoice = await tx.ownerInvoice.create({
                        data: {
                            companyId: a.companyId,
                            code,
                            agreementId: a.id,
                            periodStart: toDateCol(period.start)!,
                            periodEnd: toDateCol(period.end)!,
                            ownerName: a.ownerParty.name,
                            ownerNameAr: a.ownerParty.nameAr,
                            feeType: a.feeType ?? "PERCENT",
                            feeValue: a.feeValue ?? 0,
                            createdById: actor.userId,
                            createdByName: actor.name,
                        },
                        select: { id: true, code: true, companyId: true },
                    });
                    const total = await this.writeLines(tx, invoice, await this.figures.compute(tx, a, period, invoice.id), []);
                    const text = `Owner invoice ${code} drafted for ${periodText(period)}: ${qar(total)}`;
                    await addEvent(tx, a.companyId, { contractId: a.id }, "OWNER_BILLING", text, actor);
                    await this.audit.log(tx, { companyId: a.companyId, action: "CREATE", entityType: AUDIT_ENTITY.ownerInvoice, entityId: invoice.id, entityCode: code, summary: `${a.code}: ${text}`, places: placesOfAgreement(a) });
                    return { id: invoice.id, code };
                }),
            );
            if ("exists" in result) skipped.push({ agreementCode: a.code, reason: `Already invoiced (${result.exists})` });
            else created.push({ id: result.id, code: result.code, agreementCode: a.code });
        }
        return { created, skipped };
    }

    // ---------- Draft ----------

    // Extra works (the whole list) and notes; the automatic lines are read again at the same time
    async update(companyCode: string, userId: string, id: string, dto: UpdateInvoiceDto) {
        const extras = dto.extraWorks.map((x) => ({ description: x.description, amount: x.amount, reference: x.reference || null }));
        return this.rewriteDraft(companyCode, userId, id, extras, dto.notes || null, "Draft edited");
    }

    async recalculate(companyCode: string, userId: string, id: string) {
        return this.rewriteDraft(companyCode, userId, id, null, undefined, "Draft recalculated");
    }

    private async rewriteDraft(companyCode: string, userId: string, id: string, extras: ExtraWork[] | null, notes: string | null | undefined, what: string) {
        const { actor, invoice } = await this.load(companyCode, userId, id);
        if (invoice.status !== "DRAFT") throw new ConflictException(`${invoice.code} is ${OWNER_INVOICE_STATUS_LABEL[invoice.status].toLowerCase()} — only a draft can change`);
        const before = extraWorksOf(invoice);
        const total = await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, invoice.agreementId);
            await this.claim(tx, invoice, notes === undefined ? {} : { notes });
            const sum = await this.writeLines(tx, invoice, await this.figures.compute(tx, invoice.agreement, periodOf(invoice), invoice.id), extras ?? before);
            await this.log(tx, invoice, actor, "UPDATE", `${what}: ${qar(sum)}`, {
                total: { from: toNum(invoice.total), to: sum },
                ...(extras ? { extraWorks: { from: sumMoney(before.map((x) => x.amount)), to: sumMoney(extras.map((x) => x.amount)) } } : {}),
            });
            return sum;
        });
        return { ok: true, total };
    }

    // DRAFT → ISSUED: frozen from here on
    async issue(companyCode: string, userId: string, id: string) {
        const { actor, invoice } = await this.load(companyCode, userId, id);
        const problem = invoiceMoveProblem(invoice.status, "ISSUED");
        if (problem || invoice.status !== "DRAFT") throw new ConflictException(problem ?? "This invoice is already issued");
        const today = await this.today(companyCode);
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, invoice.agreementId);
            const now = await this.figures.compute(tx, invoice.agreement, periodOf(invoice), invoice.id);
            if (!sameFigures(now, storedFigures(invoice))) throw new ConflictException("The rent collected or the commissions changed since this draft was made — recalculate it, then issue it");
            // Nothing to pay (no rent collected) → paid at once
            const status = paidStatus(invoice.total, 0);
            await this.claim(tx, invoice, { status, issuedOn: toDateCol(today), issuedById: actor.userId, issuedByName: actor.name, ownerName: invoice.agreement.ownerParty.name, ownerNameAr: invoice.agreement.ownerParty.nameAr });
            await this.log(tx, invoice, actor, "STATUS_CHANGE", `Issued on ${today}: ${qar(invoice.total)}`, { status: { from: "Draft", to: OWNER_INVOICE_STATUS_LABEL[status] } });
        });
        return { ok: true };
    }

    // DRAFT → CANCELLED
    async cancel(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        const { actor, invoice } = await this.load(companyCode, userId, id);
        const problem = invoiceMoveProblem(invoice.status, "CANCELLED");
        if (problem) throw new ConflictException(problem);
        await this.close(invoice, "CANCELLED", dto.reason, actor);
        return { ok: true };
    }

    // ISSUED → VOID: nothing paid on it and no remittance (void those first)
    async voidInvoice(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        const { actor, invoice } = await this.load(companyCode, userId, id);
        // A zero invoice is "paid" without a payment — it can be voided too
        const untouched = ISSUED_STATUSES.includes(invoice.status) && toCents(invoice.paidAmount) === 0;
        const problem = untouched ? null : invoiceMoveProblem(invoice.status, "VOID");
        if (problem) throw new ConflictException(problem);
        await this.close(invoice, "VOID", dto.reason, actor);
        return { ok: true };
    }

    private async close(invoice: InvoiceRow, to: "CANCELLED" | "VOID", reason: string, actor: Actor) {
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, invoice.agreementId);
            const remitted = await tx.ownerRemittance.count({ where: { invoiceId: invoice.id, voidedAt: null } });
            if (remitted) throw new ConflictException("The rent of this period was already paid to the owner — void that remittance first");
            await this.claim(tx, invoice, { status: to, closeReason: reason, closedById: actor.userId, closedByName: actor.name, closedAt: new Date() });
            // Its commissions go on the next invoice (the lines stay as history)
            await tx.commission.updateMany({ where: { invoiceId: invoice.id }, data: { invoiceId: null } });
            await this.log(tx, invoice, actor, "STATUS_CHANGE", `${OWNER_INVOICE_STATUS_LABEL[to]}: ${reason}`, { status: { from: OWNER_INVOICE_STATUS_LABEL[invoice.status], to: OWNER_INVOICE_STATUS_LABEL[to] } });
        });
    }

    // ---------- Payments ----------

    async pay(companyCode: string, userId: string, id: string, dto: OwnerPaymentDto) {
        const { actor, invoice } = await this.load(companyCode, userId, id);
        if (dto.paidOn > (await this.today(companyCode))) throw new BadRequestException("The payment date can't be in the future");
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                await lockContract(tx, invoice.agreementId);
                const payment = await this.addPayment(tx, invoice, { paidOn: dto.paidOn, amount: dto.amount, method: dto.method, reference: dto.reference || null, note: dto.notes || null }, actor);
                const receipt = await this.ledger.receipt(tx, invoice.companyId, { ownerPaymentId: payment.id }, invoice.ownerName);
                await this.log(tx, invoice, actor, "UPDATE", `${qar(dto.amount)} received from the owner (${OWNER_METHOD_LABEL[dto.method].toLowerCase()}) — receipt ${receipt.code}`, { status: { from: OWNER_INVOICE_STATUS_LABEL[invoice.status], to: OWNER_INVOICE_STATUS_LABEL[payment.status] } });
                return { ok: true, receiptId: receipt.id, receiptCode: receipt.code };
            }),
        );
    }

    // A wrong payment: reversed, never edited. A deduction belongs to its remittance (409)
    async voidPayment(companyCode: string, userId: string, paymentId: string, dto: ReasonDto) {
        const actor = await this.scopes.actor(userId);
        const p = await this.prisma.ownerInvoicePayment.findFirst({ where: { id: paymentId, company: { code: companyCode }, reversesId: null, invoice: { is: invoiceScope(actor.scope) } }, include: { invoice: { include: INVOICE_INCLUDE }, receipt: { select: { code: true } } } });
        if (!p) throw new NotFoundException("Payment not found");
        if (p.method === "DEDUCTION") throw new ConflictException("This amount was deducted from the rent paid to the owner — void that remittance instead");
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, p.invoice.agreementId);
            await this.reversePayment(tx, p, dto.reason, actor);
            await this.log(tx, p.invoice, actor, "STATUS_CHANGE", `Payment of ${qar(p.amount)} (${p.receipt?.code}) voided: ${dto.reason}`, { payment: { from: "ACTIVE", to: "VOIDED" } });
        });
        return { ok: true };
    }

    // ---------- Used by the statements too (the caller holds the agreement's lock) ----------

    // THE payment write: one ledger row + paidAmount + status, never more than what is still to pay
    async addPayment(
        tx: Tx,
        invoice: { id: string; companyId: string; code: string },
        row: { paidOn: string; amount: number; method: OwnerPaymentMethod; reference?: string | null; note?: string | null; remittanceId?: string },
        actor: { userId: string | null; name: string },
    ) {
        const now = await tx.ownerInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
        if (!ISSUED_STATUSES.includes(now.status)) throw new ConflictException(`${now.code} is ${OWNER_INVOICE_STATUS_LABEL[now.status].toLowerCase()} — only an issued invoice can be paid`);
        const balance = toCents(now.total) - toCents(now.paidAmount);
        if (balance <= 0) throw new ConflictException(`${now.code} is already paid in full`);
        if (toCents(row.amount) > balance) throw new BadRequestException(`Only ${qar(fromCents(balance))} is still to pay on ${now.code}`);
        const payment = await tx.ownerInvoicePayment.create({
            data: { companyId: invoice.companyId, invoiceId: invoice.id, paidOn: toDateCol(row.paidOn)!, amount: row.amount, method: row.method, reference: row.reference ?? null, note: row.note ?? null, remittanceId: row.remittanceId ?? null, actorId: actor.userId, actorName: actor.name },
            select: { id: true },
        });
        return { id: payment.id, status: await this.setPaid(tx, now, toCents(now.paidAmount) + toCents(row.amount)) };
    }

    // A new negative row; a second void → 409 (the unique reversesId backs it up)
    async reversePayment(tx: Tx, p: { id: string; companyId: string; invoiceId: string; paidOn: Date; amount: { toString(): string }; method: OwnerPaymentMethod; remittanceId: string | null }, reason: string, actor: { userId: string | null; name: string }) {
        if (await tx.ownerInvoicePayment.count({ where: { reversesId: p.id } })) throw new ConflictException("This payment is already voided");
        const now = await tx.ownerInvoice.findUniqueOrThrow({ where: { id: p.invoiceId } });
        await tx.ownerInvoicePayment.create({
            data: { companyId: p.companyId, invoiceId: p.invoiceId, paidOn: p.paidOn, amount: fromCents(-toCents(p.amount)), method: p.method, note: reason, remittanceId: p.remittanceId, reversesId: p.id, actorId: actor.userId, actorName: actor.name },
        });
        return this.setPaid(tx, now, toCents(now.paidAmount) - toCents(p.amount));
    }

    private async setPaid(tx: Tx, now: { id: string; total: { toString(): string }; paidAmount: Prisma.Decimal }, cents: number) {
        const paidAmount = fromCents(cents);
        const status = paidStatus(now.total, paidAmount);
        const saved = await tx.ownerInvoice.updateMany({ where: { id: now.id, paidAmount: now.paidAmount, closedAt: null }, data: { paidAmount, status } });
        if (saved.count === 0) throw new ConflictException("This invoice was just changed by someone else — reload and try again");
        return status;
    }

    // An invoice in scope (404)
    async load(companyCode: string, userId: string, id: string): Promise<{ actor: Actor; invoice: InvoiceRow }> {
        const actor = await this.scopes.actor(userId);
        const invoice = await this.prisma.ownerInvoice.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, invoiceScope(actor.scope)] }, include: INVOICE_INCLUDE });
        if (!invoice) throw new NotFoundException("Invoice not found");
        return { actor, invoice };
    }

    // One timeline line on the agreement + ONE audit row
    async log(tx: Tx, invoice: InvoiceRow, actor: Actor, action: "UPDATE" | "STATUS_CHANGE", message: string, changes: Record<string, { from: unknown; to: unknown }>) {
        const text = `${invoice.code} (${periodText(periodOf(invoice))}) — ${message}`;
        await addEvent(tx, invoice.companyId, { contractId: invoice.agreementId }, "OWNER_BILLING", text, actor);
        await this.audit.log(tx, { action, entityType: AUDIT_ENTITY.ownerInvoice, entityId: invoice.id, entityCode: invoice.code, summary: `${invoice.agreement.code}: ${text}`, changes, places: placesOfAgreement(invoice.agreement) });
    }

    // ---------- Private ----------

    // Agreements in scope that run or ran
    private agreements(companyCode: string, actor: Actor, ids?: string[]) {
        return this.prisma.contract.findMany({
            where: { AND: [{ company: { code: companyCode }, kind: "MANAGEMENT", status: { in: BILLABLE_AGREEMENT_STATUSES }, ...(ids ? { id: { in: ids } } : {}) }, contractScopeFilter(actor.scope)] },
            select: AGREEMENT_SELECT,
            orderBy: { code: "asc" },
        });
    }

    // Conditional change of the invoice row (someone else was faster → 409)
    private async claim(tx: Tx, invoice: InvoiceRow, data: Prisma.OwnerInvoiceUncheckedUpdateManyInput) {
        const saved = await tx.ownerInvoice.updateMany({ where: { id: invoice.id, status: invoice.status, updatedAt: invoice.updatedAt }, data: { ...data, updatedAt: new Date() } });
        if (saved.count === 0) throw new ConflictException("This invoice was just changed by someone else — reload and try again");
    }

    // The lines of a draft: automatic ones + extra works; the commissions on it are claimed (others are let go). Returns the total
    private async writeLines(tx: Tx, invoice: { id: string; companyId: string }, figures: Figures, extras: ExtraWork[]): Promise<number> {
        await tx.ownerInvoiceLine.deleteMany({ where: { invoiceId: invoice.id } });
        const lines = [...figures.lines, ...extras.map((x) => ({ kind: "EXTRA_WORK" as const, ...x, commissionId: null }))];
        await tx.ownerInvoiceLine.createMany({ data: lines.map((l, sortOrder) => ({ companyId: invoice.companyId, invoiceId: invoice.id, kind: l.kind, description: l.description, amount: l.amount, reference: l.reference, commissionId: l.commissionId, sortOrder })) });

        const ids = figures.lines.map((l) => l.commissionId).filter((x): x is string => !!x);
        await tx.commission.updateMany({ where: { invoiceId: invoice.id, id: { notIn: ids } }, data: { invoiceId: null } });
        if (ids.length) {
            const claimed = await tx.commission.updateMany({ where: { id: { in: ids }, status: { in: BILLABLE_COMMISSION_STATUSES }, OR: [{ invoiceId: null }, { invoiceId: invoice.id }] }, data: { invoiceId: invoice.id } });
            if (claimed.count !== ids.length) throw new ConflictException("A commission was just changed by someone else — try again");
        }
        const total = sumMoney(lines.map((l) => l.amount));
        await tx.ownerInvoice.update({ where: { id: invoice.id }, data: { rentCollected: figures.rentCollected, rentCorrection: figures.rentCorrection, total } });
        return total;
    }

    private async today(companyCode: string) {
        return plain(await this.settings.companyToday(companyCode))!;
    }
}

// ---------- Shapes ----------

const extraWorksOf = (i: InvoiceRow): ExtraWork[] => i.lines.filter((l) => l.kind === "EXTRA_WORK").map((l) => ({ description: l.description, amount: toNum(l.amount)!, reference: l.reference }));

// What the draft says now, to compare with a new calculation
const storedFigures = (i: InvoiceRow): Figures => ({
    rentCollected: toNum(i.rentCollected)!,
    rentCorrection: toNum(i.rentCorrection)!,
    lines: i.lines.filter((l) => l.kind !== "EXTRA_WORK").map((l) => ({ kind: l.kind as AutoLine["kind"], description: l.description, amount: toNum(l.amount)!, reference: l.reference, commissionId: l.commissionId })),
});

const toPaymentRow = (p: InvoiceRow["payments"][number]) => ({
    id: p.id,
    paidOn: plain(p.paidOn)!,
    amount: toNum(p.amount)!,
    method: p.method,
    reference: p.reference,
    note: p.note,
    receipt: p.receipt,
    reversal: !!p.reversesId, // a "void" row
    voided: !!p.reversedBy,
    actorName: p.actorName,
});

// List row: amounts as numbers, dates "YYYY-MM-DD"
export function toInvoiceRow(i: InvoiceRow) {
    const total = toNum(i.total)!;
    const paid = toNum(i.paidAmount)!;
    const counts = i.status !== "CANCELLED" && i.status !== "VOID";
    const r = i.remittances[0];
    return {
        id: i.id,
        code: i.code,
        status: i.status,
        agreementId: i.agreementId,
        agreementCode: i.agreement.code,
        ownerId: i.agreement.ownerPartyId,
        ownerName: i.ownerName,
        buildingId: i.agreement.buildingId,
        buildingName: i.agreement.building.name,
        periodStart: plain(i.periodStart)!,
        periodEnd: plain(i.periodEnd)!,
        rentCollected: toNum(i.rentCollected)!,
        rentCorrection: toNum(i.rentCorrection)!,
        total,
        paid,
        balance: counts ? fromCents(toCents(total) - toCents(paid)) : 0,
        issuedOn: plain(i.issuedOn),
        remittance: r ? { id: r.id, amount: toNum(r.amount)!, deducted: toNum(r.deductedAmount)!, paidOn: plain(r.paidOn)! } : null,
    };
}
