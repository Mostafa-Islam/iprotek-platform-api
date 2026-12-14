/**
 * File: src/leasing/dashboard/rent-dashboard.service.ts
 * Purpose: Rent widgets of the home dashboard (Step 39, rent.view): sections of GET /leasing-dashboard, built from the lists'
 *          OWN filters (rent-scope.ts), so every number matches the list it links to:
 *          - overdueRent      = /rent?view=overdue[&aging=…] (THE arrears rule) — count + QAR per bucket, the 5 oldest
 *          - chequesToDeposit = /cheques?view=to-deposit (cheque date ≤ today + 7, rent still to pay)
 *          - bouncedCheques   = /cheques?view=bounced (the rent is still to pay)
 *          - depositsToRefund = /deposits?view=to-refund (the lease ended / the offer is off)
 *          Without rent.view → {} (the widgets render nothing).
 */
import { Injectable } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { actorCan, DataScopeService } from "../../auth/data-scope.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { plain, toNum } from "../leasing-scope.js";
import { AGING_BUCKETS, arrearsInfo, balanceOf, type AgingBucket } from "../rent/arrears-rules.js";
import { fromCents, toCents } from "../rent/money.js";
import { chequeListWhere, chequeScope, depositListWhere, depositScope, installmentListWhere, installmentScope } from "../rent/rent-scope.js";

// Rows per list
const TOP = 5;

const LEASE = { id: true, code: true, tenantParty: { select: { name: true } }, units: { select: { unit: { select: { number: true } } } }, building: { select: { name: true } } } satisfies Prisma.ContractSelect;
type Lease = Prisma.ContractGetPayload<{ select: typeof LEASE }>;
const leaseRef = (c: Lease) => ({ contractId: c.id, contractCode: c.code, tenantName: c.tenantParty?.name ?? "", unitNumber: c.units.map((u) => u.unit.number).join(", "), buildingName: c.building.name });

@Injectable()
export class RentDashboardService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: permissions + scope
        private readonly settings: SettingsService, // core: company today, grace days
    ) { }

    async dashboard(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, "rent.view")) return {};
        const today = plain(await this.settings.companyToday(companyCode))!;
        const { graceDays } = await this.settings.getSetting(companyCode, "rent");
        const company = { company: { code: companyCode } };

        // ---------- Overdue rent + aging ----------
        const overdue = (aging?: AgingBucket): Prisma.RentInstallmentWhereInput => ({ AND: [company, installmentScope(actor.scope), ...installmentListWhere({ view: "overdue", aging }, today, graceDays)] });
        const buckets = await Promise.all(
            AGING_BUCKETS.map(async (bucket) => {
                const s = await this.prisma.rentInstallment.aggregate({ where: overdue(bucket), _count: true, _sum: { amount: true, paidAmount: true, waivedAmount: true } });
                return { bucket, count: s._count, total: fromCents(toCents(s._sum.amount) - toCents(s._sum.paidAmount) - toCents(s._sum.waivedAmount)) };
            }),
        );
        const oldest = await this.prisma.rentInstallment.findMany({ where: overdue(), orderBy: { dueDate: "asc" }, take: TOP, include: { contract: { select: LEASE } } });

        // ---------- Cheques ----------
        const cheques = async (view: "to-deposit" | "bounced") => {
            const where: Prisma.RentChequeWhereInput = { AND: [company, chequeScope(actor.scope), ...chequeListWhere({ view }, today)] };
            const s = await this.prisma.rentCheque.aggregate({ where, _count: true, _sum: { amount: true } });
            const rows = await this.prisma.rentCheque.findMany({ where, orderBy: { chequeDate: "asc" }, take: TOP, include: { contract: { select: LEASE } } });
            return {
                count: s._count,
                total: toNum(s._sum.amount) ?? 0,
                top: rows.map((c) => ({ id: c.id, chequeNumber: c.chequeNumber, bankName: c.bankName, amount: toNum(c.amount)!, chequeDate: plain(c.chequeDate)!, bouncedOn: plain(c.bouncedOn), ...leaseRef(c.contract) })),
            };
        };

        // ---------- Deposits ----------
        const toRefund: Prisma.DepositWhereInput = { AND: [company, depositScope(actor.scope), ...depositListWhere({ view: "to-refund" })] };
        const refundSum = await this.prisma.deposit.aggregate({ where: toRefund, _count: true, _sum: { heldAmount: true } });
        const refundRows = await this.prisma.deposit.findMany({
            where: toRefund,
            orderBy: { updatedAt: "asc" },
            take: TOP,
            include: { contract: { select: LEASE }, offer: { select: { id: true, code: true, unit: { select: { number: true } }, enquiry: { select: { prospectName: true } } } } },
        });

        return {
            overdueRent: {
                count: buckets.reduce((a, b) => a + b.count, 0),
                total: fromCents(buckets.reduce((a, b) => a + toCents(b.total), 0)),
                buckets,
                top: oldest.map((i) => ({ id: i.id, number: i.number, dueDate: plain(i.dueDate)!, balance: balanceOf(i), daysLate: arrearsInfo({ status: i.status, dueDate: plain(i.dueDate)! }, today, graceDays).daysLate, ...leaseRef(i.contract) })),
            },
            chequesToDeposit: await cheques("to-deposit"),
            bouncedCheques: await cheques("bounced"),
            depositsToRefund: {
                count: refundSum._count,
                total: toNum(refundSum._sum.heldAmount) ?? 0,
                top: refundRows.map((d) => ({
                    id: d.id,
                    heldAmount: toNum(d.heldAmount)!,
                    code: d.contract?.code ?? d.offer!.code,
                    href: d.contract ? `/contracts/${d.contract.id}` : `/leasing/offers/${d.offer!.id}`,
                    partyName: d.contract ? (d.contract.tenantParty?.name ?? "") : d.offer!.enquiry.prospectName,
                    unitNumber: d.contract ? leaseRef(d.contract).unitNumber : d.offer!.unit.number,
                })),
            },
        };
    }
}
