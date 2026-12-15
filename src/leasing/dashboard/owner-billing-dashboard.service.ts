/**
 * File: src/leasing/dashboard/owner-billing-dashboard.service.ts
 * Purpose: Owner billing widgets of the home dashboard (Step 40, owner-billing.view): sections of GET /leasing-dashboard, built
 *          from the lists' OWN filters, so every number matches the list it links to:
 *          - invoicesToIssue     = /owner-invoices?view=to-issue (drafts)
 *          - unpaidOwnerInvoices = /owner-invoices?view=unpaid (issued, still to pay)
 *          - commissionsDue      = /commissions?view=due (still to pay to the agent)
 *          Units blocked for rent arrears: the facilities dashboard shows them (its own list). Without the permission → {}.
 */
import { Injectable } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { actorCan, DataScopeService } from "../../auth/data-scope.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { commissionListWhere, commissionScope } from "../commissions/commissions.service.js";
import { plain, toNum } from "../leasing-scope.js";
import { invoiceScope, ownerInvoiceListWhere } from "../owner-billing/owner-invoices.service.js";
import { fromCents, toCents } from "../rent/money.js";

// Rows per list
const TOP = 5;

@Injectable()
export class OwnerBillingDashboardService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: permissions + scope
    ) { }

    async dashboard(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, "owner-billing.view")) return {};
        const company = { company: { code: companyCode } };

        // ---------- Owner invoices (oldest period first) ----------
        const invoices = async (view: "to-issue" | "unpaid") => {
            const where: Prisma.OwnerInvoiceWhereInput = { AND: [company, invoiceScope(actor.scope), ...ownerInvoiceListWhere({ view })] };
            const s = await this.prisma.ownerInvoice.aggregate({ where, _count: true, _sum: { total: true, paidAmount: true } });
            const rows = await this.prisma.ownerInvoice.findMany({ where, orderBy: [{ periodEnd: "asc" }, { code: "asc" }], take: TOP, include: { agreement: { select: { code: true, building: { select: { name: true } } } } } });
            return {
                count: s._count,
                total: fromCents(toCents(s._sum.total) - toCents(s._sum.paidAmount)), // a draft has nothing paid
                top: rows.map((i) => ({ id: i.id, code: i.code, ownerName: i.ownerName, buildingName: i.agreement.building.name, periodStart: plain(i.periodStart)!, periodEnd: plain(i.periodEnd)!, balance: fromCents(toCents(i.total) - toCents(i.paidAmount)) })),
            };
        };

        // ---------- Commissions ----------
        const due: Prisma.CommissionWhereInput = { AND: [company, commissionScope(actor.scope), ...commissionListWhere({ view: "due" })] };
        const sum = await this.prisma.commission.aggregate({ where: due, _count: true, _sum: { amount: true } });
        const top = await this.prisma.commission.findMany({ where: due, orderBy: { createdAt: "asc" }, take: TOP, include: { agentParty: { select: { name: true } }, contract: { select: { id: true, code: true } } } });

        return {
            invoicesToIssue: await invoices("to-issue"),
            unpaidOwnerInvoices: await invoices("unpaid"),
            commissionsDue: {
                count: sum._count,
                total: toNum(sum._sum.amount) ?? 0,
                top: top.map((c) => ({ id: c.id, code: c.code, status: c.status, agentName: c.agentParty.name, contractId: c.contract.id, contractCode: c.contract.code, amount: toNum(c.amount)! })),
            },
        };
    }
}
