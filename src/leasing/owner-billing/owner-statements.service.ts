/**
 * File: src/leasing/owner-billing/owner-statements.service.ts
 * Purpose: Owner statements and remittances (Step 40, #15). A statement belongs to ONE agreement + period = its live invoice
 *          (the id in the URL is the invoice's), so both always show the same frozen figures (owner-statement-math.ts).
 *          - list / one statement (print: the payments received, the invoice lines, net to the owner)
 *          - remit: records the rent paid over to the owner; "deduct the invoice" settles the invoice from the rent in the
 *            SAME transaction (a DEDUCTION payment). Needs an issued invoice; one live remittance per agreement + period
 *          - voidRemittance: reverses its deduction too
 *          Locks the agreement first; a timeline line + ONE audit row per write (through OwnerInvoicesService.log).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { DataScopeService } from "../../auth/data-scope.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { plain, toDateCol, toNum } from "../leasing-scope.js";
import type { ReasonDto } from "../leasing.schema.js";
import { amountInWords } from "../rent/amount-in-words.js";
import { fromCents, qar, toCents } from "../rent/money.js";
import { lockContract } from "../rent/rent-scope.js";
import { RentService } from "../rent/rent.service.js";
import type { OwnerInvoiceFilterDto, RemittanceDto } from "./owner-billing.schema.js";
import { OwnerFiguresService } from "./owner-figures.service.js";
import { INVOICE_INCLUDE, invoiceScope, OWNER_METHOD_LABEL, OwnerInvoicesService, ownerInvoiceListWhere, periodOf, toInvoiceRow, type InvoiceRow } from "./owner-invoices.service.js";
import { ISSUED_STATUSES } from "./owner-invoice-status.js";
import { ownerStatement, remittanceSplit } from "./owner-statement-math.js";

@Injectable()
export class OwnerStatementsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly invoices: OwnerInvoicesService,
        private readonly figures: OwnerFiguresService,
        private readonly rent: RentService, // the header of printed pages
    ) { }

    // ---------- Reads ----------

    async findAll(companyCode: string, userId: string, filter: OwnerInvoiceFilterDto) {
        const actor = await this.scopes.actor(userId);
        const rows = await this.prisma.ownerInvoice.findMany({
            where: { AND: [{ company: { code: companyCode }, closedAt: null }, invoiceScope(actor.scope), ...ownerInvoiceListWhere(filter)] },
            include: INVOICE_INCLUDE,
            orderBy: [{ periodEnd: "desc" }, { code: "desc" }],
        });
        return rows.map((i) => ({ ...toInvoiceRow(i), statement: statementOf(i) }));
    }

    async findOne(companyCode: string, userId: string, invoiceId: string) {
        const { invoice } = await this.invoices.load(companyCode, userId, invoiceId);
        if (invoice.closedAt) throw new NotFoundException("This invoice was cancelled — its period has no statement");
        const period = periodOf(invoice);
        const payments = await this.figures.payments(this.prisma, invoice.agreement, period);
        const collectedNow = payments.reduce((sum, p) => sum + toCents(p.amount), 0);
        const remittance = await this.prisma.ownerRemittance.findFirst({ where: { invoiceId, voidedAt: null } });
        const statement = statementOf(invoice);
        const issued = ISSUED_STATUSES.includes(invoice.status);
        return {
            ...toInvoiceRow(invoice),
            company: await this.rent.companyHeader(companyCode),
            owner: { ...invoice.agreement.ownerParty, name: invoice.ownerName, nameAr: invoice.ownerNameAr },
            unitNumbers: invoice.agreement.units.map((u) => u.unit.number),
            statement,
            netInWords: amountInWords(remittance ? toNum(remittance.amount)! : statement.net),
            lines: invoice.lines.map((l) => ({ id: l.id, kind: l.kind, description: l.description, amount: toNum(l.amount)!, reference: l.reference })),
            payments: payments.map((p) => ({
                id: p.id,
                receivedOn: plain(p.receivedOn)!,
                amount: toNum(p.amount)!,
                method: p.method,
                receiptCode: p.receipt?.code ?? null,
                contractCode: p.contract.code,
                tenantName: p.contract.tenantParty?.name ?? "",
                unitNumber: p.contract.units.map((u) => u.unit.number).join(", "),
            })),
            // Changed after the invoice was issued (a void, a bounce…): corrected on the next invoice
            changedSince: issued ? fromCents(collectedNow - toCents(invoice.rentCollected)) : 0,
            remittance: remittance
                ? {
                      id: remittance.id,
                      amount: toNum(remittance.amount)!,
                      deducted: toNum(remittance.deductedAmount)!,
                      paidOn: plain(remittance.paidOn)!,
                      method: remittance.method ? OWNER_METHOD_LABEL[remittance.method] : null,
                      reference: remittance.reference,
                      notes: remittance.notes,
                      recordedByName: remittance.recordedByName,
                  }
                : null,
            // What "Pay the owner" would record, with and without the deduction
            canRemit: issued && !remittance && toCents(statement.collected) > 0,
            remitDeducted: remittanceSplit(statement.collected, toInvoiceRow(invoice).balance, true),
            remitFull: remittanceSplit(statement.collected, toInvoiceRow(invoice).balance, false),
        };
    }

    // ---------- Remittance ----------

    async remit(companyCode: string, userId: string, invoiceId: string, dto: RemittanceDto) {
        const { actor, invoice } = await this.invoices.load(companyCode, userId, invoiceId);
        if (!ISSUED_STATUSES.includes(invoice.status)) throw new ConflictException(invoice.status === "DRAFT" ? `Issue ${invoice.code} first — its figures aren't final yet` : `${invoice.code} was cancelled`);
        if (dto.paidOn > plain(await this.settings.companyToday(companyCode))!) throw new BadRequestException("The date can't be in the future");
        return this.prisma.$transaction(async (tx) => {
            await lockContract(tx, invoice.agreementId);
            const before = await tx.ownerRemittance.findFirst({ where: { agreementId: invoice.agreementId, periodStart: invoice.periodStart, voidedAt: null }, select: { paidOn: true } });
            if (before) throw new ConflictException(`The rent of this period was already paid to the owner on ${plain(before.paidOn)}`);
            // Read again under the lock: a payment may have just changed the balance, or the invoice was voided
            const now = await tx.ownerInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
            if (!ISSUED_STATUSES.includes(now.status)) throw new ConflictException("This invoice was just changed by someone else — reload and try again");
            const collected = fromCents(toCents(now.rentCollected) + toCents(now.rentCorrection));
            if (toCents(collected) <= 0) throw new BadRequestException("No rent was collected in this period — there is nothing to pay to the owner");
            const { deducted, amount } = remittanceSplit(collected, fromCents(toCents(now.total) - toCents(now.paidAmount)), dto.deductInvoice);
            if (amount > 0 && !dto.method) throw new BadRequestException("Select how the owner was paid");

            const remittance = await tx.ownerRemittance.create({
                data: {
                    companyId: invoice.companyId,
                    agreementId: invoice.agreementId,
                    invoiceId,
                    periodStart: invoice.periodStart,
                    periodEnd: invoice.periodEnd,
                    rentCollected: now.rentCollected,
                    rentCorrection: now.rentCorrection,
                    deductedAmount: deducted,
                    amount,
                    paidOn: toDateCol(dto.paidOn)!,
                    method: amount > 0 ? dto.method : null,
                    reference: dto.reference || null,
                    notes: dto.notes || null,
                    recordedById: actor.userId,
                    recordedByName: actor.name,
                },
                select: { id: true },
            });
            if (deducted > 0) await this.invoices.addPayment(tx, invoice, { paidOn: dto.paidOn, amount: deducted, method: "DEDUCTION", remittanceId: remittance.id }, actor);
            await this.invoices.log(tx, invoice, actor, "UPDATE", `${qar(amount)} paid to the owner on ${dto.paidOn}${deducted > 0 ? `, ${qar(deducted)} deducted for the invoice` : ""}`, { paidToOwner: { from: null, to: amount }, deducted: { from: null, to: deducted } });
            return { ok: true, id: remittance.id, amount, deducted };
        });
    }

    async voidRemittance(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        const actor = await this.scopes.actor(userId);
        const r = await this.prisma.ownerRemittance.findFirst({ where: { id, company: { code: companyCode }, invoice: { is: invoiceScope(actor.scope) } }, include: { invoice: { include: INVOICE_INCLUDE } } });
        if (!r) throw new NotFoundException("Remittance not found");
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, r.agreementId);
            const moved = await tx.ownerRemittance.updateMany({ where: { id, voidedAt: null }, data: { voidReason: dto.reason, voidedById: actor.userId, voidedByName: actor.name, voidedAt: new Date() } });
            if (moved.count === 0) throw new ConflictException("This remittance is already voided");
            const deduction = await tx.ownerInvoicePayment.findFirst({ where: { remittanceId: id, reversesId: null } });
            if (deduction) await this.invoices.reversePayment(tx, deduction, dto.reason, actor);
            await this.invoices.log(tx, r.invoice, actor, "STATUS_CHANGE", `Payment of ${qar(r.amount)} to the owner voided: ${dto.reason}`, { remittance: { from: "ACTIVE", to: "VOIDED" } });
        });
        return { ok: true };
    }
}

const statementOf = (i: InvoiceRow) => ownerStatement({ rentCollected: i.rentCollected, rentCorrection: i.rentCorrection, lines: i.lines, payments: i.payments });
