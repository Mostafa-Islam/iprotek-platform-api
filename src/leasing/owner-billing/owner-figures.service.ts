/**
 * File: src/leasing/owner-billing/owner-figures.service.ts
 * Purpose: Reads what an owner invoice is made of (Step 40, #15) and turns it into its automatic lines with THE rules
 *          (billing-period.ts, owner-statement-math.ts). Shared by generate / recalculate / issue and by the statements:
 *          - rent collected: payments RECEIVED in the period (payment date, voided ones left out, "Deposit" included) on the
 *            tenant leases of the agreement's units (no units = the whole building)
 *          - correction: the other issued invoices of the agreement — and of the ones it renews / that renew it
 *          - commissions: payer OWNER, approved or paid, not on another invoice, on a lease of this owner and these units
 *          - for the monthly owner report (Step 41): the overdue rent and the cheques of those leases (arrears, chequesDue)
 *          Reads only, also inside a transaction: queries run one after another and no read loads 2+ relations (Prisma would run
 *          those at the same time on the transaction's one connection).
 */
import { Injectable } from "@nestjs/common";
import type { ContractStatus, Prisma } from "../../generated/prisma/client.js";
import { BILLABLE_COMMISSION_STATUSES } from "../commissions/commission-status.js";
import { commissionTermsText } from "../commissions/commission-rules.js";
import { holdingEnd } from "../contracts/lease-rules.js";
import { plain, toDateCol, toNum, type Tx } from "../leasing-scope.js";
import { LIVE_CHEQUE_STATUSES } from "../cheques/cheque-status.js";
import { sumMoney } from "../rent/money.js";
import { arrearsWhere } from "../rent/rent-scope.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import { coveredShare, type AgreementDates, type Period } from "./billing-period.js";
import { ISSUED_STATUSES } from "./owner-invoice-status.js";
import { feeLines, rentCorrection } from "./owner-statement-math.js";

type Db = Tx | PrismaService;

// Agreements that run or ran (a draft / signed one has nothing to invoice)
export const BILLABLE_AGREEMENT_STATUSES: ContractStatus[] = ["ACTIVE", "RENEWED", "TERMINATED", "EXPIRED"];

export const AGREEMENT_SELECT = {
    id: true,
    companyId: true,
    code: true,
    status: true,
    buildingId: true,
    startDate: true,
    endDate: true,
    plannedEndDate: true,
    endedOn: true,
    paymentFrequency: true,
    feeType: true,
    feeValue: true,
    renewalOfId: true,
    ownerPartyId: true,
    ownerParty: { select: { id: true, code: true, name: true, nameAr: true, phone: true, email: true, contactEmail: true, crNumber: true } },
    building: { select: { id: true, code: true, name: true, nameAr: true } },
    units: { select: { unit: { select: { id: true, number: true } } } },
} satisfies Prisma.ContractSelect;
export type AgreementRow = Prisma.ContractGetPayload<{ select: typeof AGREEMENT_SELECT }>;

// Audit / history places: each unit, or the whole building
export const placesOfAgreement = (a: AgreementRow) => (a.units.length ? a.units.map((u) => ({ buildingId: a.buildingId, unitId: u.unit.id })) : [{ buildingId: a.buildingId }]);

export const datesOf = (a: AgreementRow): AgreementDates => ({
    startDate: plain(a.startDate)!,
    // The real end: ended on, else the planned end of a notice, else the end date
    endDate: plain(a.endedOn) ?? holdingEnd({ endDate: plain(a.endDate)!, plannedEndDate: plain(a.plannedEndDate) }),
    frequency: a.paymentFrequency ?? "MONTHLY",
});

// What an agreement covers (no units = the whole building)
const COVERAGE_SELECT = { companyId: true, buildingId: true, units: { select: { unit: { select: { id: true } } } } } satisfies Prisma.ContractSelect;
type Coverage = Prisma.ContractGetPayload<{ select: typeof COVERAGE_SELECT }>;

// Tenant leases of the agreement's units
const leasesOf = (a: Coverage): Prisma.ContractWhereInput => ({
    companyId: a.companyId,
    kind: "TENANT_LEASE",
    buildingId: a.buildingId,
    ...(a.units.length ? { units: { some: { unitId: { in: a.units.map((u) => u.unit.id) } } } } : {}),
});

// Unit and tenant of a lease, for printed lists
const LEASE_LABEL = { code: true, tenantParty: { select: { name: true, nameAr: true } }, units: { select: { unit: { select: { number: true } } } } } satisfies Prisma.ContractSelect;

const paymentsIn = (a: Coverage, p: Period): Prisma.RentPaymentWhereInput => ({
    companyId: a.companyId,
    status: "ACTIVE",
    receivedOn: { gte: toDateCol(p.start)!, lte: toDateCol(p.end)! },
    contract: { is: leasesOf(a) },
});

export type AutoLine = { kind: "MANAGEMENT_FEE" | "FEE_CORRECTION" | "COMMISSION"; description: string; amount: number; reference: string | null; commissionId: string | null };
export type Figures = { rentCollected: number; rentCorrection: number; lines: AutoLine[] };

// Two drafts are the same when every automatic number is the same (a draft that is out of date can't be issued)
export const sameFigures = (a: Figures, b: Figures) => {
    const key = (f: Figures) => JSON.stringify([f.rentCollected, f.rentCorrection, f.lines.map((l) => [l.kind, l.amount, l.commissionId])]);
    return key(a) === key(b);
};

@Injectable()
export class OwnerFiguresService {
    async collected(db: Db, a: Coverage, p: Period): Promise<number> {
        const rows = await db.rentPayment.findMany({ where: paymentsIn(a, p), select: { amount: true } });
        return sumMoney(rows.map((r) => r.amount));
    }

    // The payments themselves (statement print)
    payments(db: Db, a: AgreementRow, p: Period) {
        return db.rentPayment.findMany({
            where: paymentsIn(a, p),
            orderBy: [{ receivedOn: "asc" }, { createdAt: "asc" }],
            select: { id: true, receivedOn: true, amount: true, method: true, receipt: { select: { code: true } }, contract: { select: { id: true, code: true, tenantParty: { select: { name: true, nameAr: true } }, units: { select: { unit: { select: { number: true } } } } } } },
        });
    }

    // ---------- Monthly owner report (Step 41; never inside a transaction: these reads load several relations) ----------

    // Overdue installments (THE arrears rule) of the covered leases, oldest first
    arrears(a: AgreementRow, db: PrismaService, today: string, graceDays: number) {
        return db.rentInstallment.findMany({
            where: { AND: [{ companyId: a.companyId, contract: { is: leasesOf(a) } }, arrearsWhere(today, graceDays)] },
            orderBy: [{ dueDate: "asc" }, { number: "asc" }],
            select: { status: true, dueDate: true, amount: true, paidAmount: true, waivedAmount: true, contract: { select: LEASE_LABEL } },
        });
    }

    // Cheques dated in the period that still count (in hand, deposited, cleared)
    chequesDue(a: AgreementRow, db: PrismaService, p: Period) {
        return db.rentCheque.findMany({
            where: { companyId: a.companyId, contract: { is: leasesOf(a) }, status: { in: LIVE_CHEQUE_STATUSES }, chequeDate: { gte: toDateCol(p.start)!, lte: toDateCol(p.end)! } },
            orderBy: [{ chequeDate: "asc" }, { chequeNumber: "asc" }],
            select: { chequeNumber: true, bankName: true, chequeDate: true, amount: true, status: true, contract: { select: LEASE_LABEL } },
        });
    }

    // Everything automatic on the invoice of one agreement and period (invoiceId = the draft itself, if it exists)
    async compute(db: Db, a: AgreementRow, p: Period, invoiceId: string | null): Promise<Figures> {
        const rentCollected = await this.collected(db, a, p);

        // Other issued invoices of the agreement family: what their period collected now
        const others = await db.ownerInvoice.findMany({
            where: { agreementId: { in: await this.family(db, a) }, status: { in: ISSUED_STATUSES }, ...(invoiceId ? { id: { not: invoiceId } } : {}) },
            select: { periodStart: true, periodEnd: true, rentCollected: true, rentCorrection: true, agreementId: true },
            orderBy: { periodStart: "asc" },
        });
        const coverage = new Map<string, Coverage>([[a.id, a]]); // an agreement and its renewals may cover other units
        const changes = [];
        for (const o of others) {
            const covered = coverage.get(o.agreementId) ?? (await db.contract.findUniqueOrThrow({ where: { id: o.agreementId }, select: COVERAGE_SELECT }));
            coverage.set(o.agreementId, covered);
            const collectedNow = await this.collected(db, covered, { start: plain(o.periodStart)!, end: plain(o.periodEnd)! });
            changes.push({ collectedNow, rentCollected: o.rentCollected, rentCorrection: o.rentCorrection });
        }
        const correction = rentCorrection(rentCollected, changes);

        const fee = { type: a.feeType ?? ("PERCENT" as const), value: toNum(a.feeValue) ?? 0, share: coveredShare(p, a.paymentFrequency ?? "MONTHLY") };
        const commissions = await db.commission.findMany({
            where: {
                companyId: a.companyId,
                payer: "OWNER",
                status: { in: BILLABLE_COMMISSION_STATUSES },
                OR: [{ invoiceId: null }, ...(invoiceId ? [{ invoiceId }] : [])],
                contract: { is: { ...leasesOf(a), ownerPartyId: a.ownerPartyId } },
            },
            orderBy: { code: "asc" },
            select: { id: true, code: true, amount: true, basis: true, value: true, agentPartyId: true, contractId: true },
        });
        // Names for the line texts: one relation per read (see the header)
        const agents = commissions.length ? await db.leaseParty.findMany({ where: { id: { in: commissions.map((c) => c.agentPartyId) } }, select: { id: true, name: true } }) : [];
        const leases = commissions.length ? await db.contract.findMany({ where: { id: { in: commissions.map((c) => c.contractId) } }, select: { id: true, code: true, units: { select: { unit: { select: { number: true } } } } } }) : [];
        const commissionText = (c: (typeof commissions)[number]) => {
            const lease = leases.find((l) => l.id === c.contractId);
            const units = lease?.units.map((u) => u.unit.number).join(", ") ?? "";
            return `Agent commission — ${agents.find((p) => p.id === c.agentPartyId)?.name ?? ""}, ${lease?.code ?? ""} (${units}), ${commissionTermsText(c.basis, toNum(c.value)!)}`;
        };
        return {
            rentCollected,
            rentCorrection: correction,
            lines: [
                ...feeLines(fee, rentCollected, correction).map((l) => ({ ...l, reference: null, commissionId: null })),
                ...commissions.map((c) => ({
                    kind: "COMMISSION" as const,
                    description: commissionText(c),
                    amount: toNum(c.amount)!,
                    reference: c.code,
                    commissionId: c.id,
                })),
            ],
        };
    }

    // The agreement, the ones it renews and the ones that renew it
    private async family(db: Db, a: AgreementRow): Promise<string[]> {
        const ids = new Set([a.id]);
        let up = a.renewalOfId;
        while (up && !ids.has(up)) {
            ids.add(up);
            up = (await db.contract.findUnique({ where: { id: up }, select: { renewalOfId: true } }))?.renewalOfId ?? null;
        }
        let down = await db.contract.findUnique({ where: { renewalOfId: a.id }, select: { id: true } });
        while (down && !ids.has(down.id)) {
            ids.add(down.id);
            down = await db.contract.findUnique({ where: { renewalOfId: down.id }, select: { id: true } });
        }
        return [...ids];
    }
}
