/**
 * File: src/leasing/commissions/commissions.service.ts
 * Purpose: Agents' commissions (Step 40, #13). Scope through the lease (outside → 404). Permissions owner-billing.*.
 *          - createForActivation: called inside the lease's activation transaction when the contract names an agent (COM-000001);
 *            the amount comes from the contract's frozen terms (commission-rules.ts)
 *          - approve (four-eyes setting), pay to the agent, cancel (reason) — every move locks the lease first, is conditional
 *            (status + updatedAt → 409) and writes a timeline line (OWNER_BILLING) + ONE audit row
 *          - payer OWNER: OwnerInvoicesService puts it on the owner's next invoice (invoiceId); while it is on one it can't be
 *            cancelled (409)
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService, type Actor, type DataScope } from "../../auth/data-scope.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { addEvent, contractScopeFilter, nextLeasingCode, plain, toDateCol, toNum, type Tx } from "../leasing-scope.js";
import type { ReasonDto } from "../leasing.schema.js";
import { qar } from "../rent/money.js";
import { lockContract } from "../rent/rent-scope.js";
import { commissionAmount, commissionApproverProblem, commissionTermsText, type CommissionBasis } from "./commission-rules.js";
import { COMMISSION_STATUS_LABEL, commissionMoveProblem, OPEN_COMMISSION_STATUSES, type CommissionStatus } from "./commission-status.js";
import type { CommissionFilterDto, PayCommissionDto } from "./commission.schema.js";

export const PAYER_LABEL = { OWNER: "Owner", TENANT: "Tenant", COMPANY: "Company" } as const;

const COMMISSION_INCLUDE = {
    agentParty: { select: { id: true, code: true, name: true } },
    invoice: { select: { id: true, code: true, status: true } },
    contract: {
        select: {
            id: true,
            code: true,
            buildingId: true,
            renewalOfId: true,
            building: { select: { name: true } },
            tenantParty: { select: { name: true } },
            ownerParty: { select: { id: true, name: true } },
            units: { select: { unit: { select: { id: true, number: true } } } },
        },
    },
} satisfies Prisma.CommissionInclude;
type CommissionRow = Prisma.CommissionGetPayload<{ include: typeof COMMISSION_INCLUDE }>;

export const commissionScope = (scope: DataScope): Prisma.CommissionWhereInput => ({ contract: { is: contractScopeFilter(scope) } });

// ONE "where" for the list and the dashboard
export function commissionListWhere(filter: Partial<CommissionFilterDto>): Prisma.CommissionWhereInput[] {
    const search = filter.search;
    return [
        filter.view === "due" ? { status: { in: OPEN_COMMISSION_STATUSES } } : {},
        filter.status ? { status: { in: filter.status } } : {},
        filter.payer ? { payer: filter.payer } : {},
        filter.contractId ? { contractId: filter.contractId } : {},
        filter.agentId ? { agentPartyId: filter.agentId } : {},
        filter.buildingId ? { contract: { is: { buildingId: filter.buildingId } } } : {},
        search
            ? {
                  OR: [
                      { code: { contains: search, mode: "insensitive" } },
                      { agentParty: { is: { name: { contains: search, mode: "insensitive" } } } },
                      { contract: { is: { code: { contains: search, mode: "insensitive" } } } },
                  ],
              }
            : {},
    ];
}

// The lease fields a commission is made from
export type CommissionLease = {
    id: string;
    companyId: string;
    monthlyRent: { toString(): string } | null;
    renewalOfId: string | null;
    agentPartyId: string | null;
    commissionBasis: CommissionBasis | null;
    commissionValue: { toString(): string } | null;
    commissionPayer: "OWNER" | "TENANT" | "COMPANY" | null;
};

@Injectable()
export class CommissionsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
    ) { }

    // ---------- Reads ----------

    async findAll(companyCode: string, userId: string, filter: CommissionFilterDto) {
        const actor = await this.scopes.actor(userId);
        const rows = await this.prisma.commission.findMany({
            where: { AND: [{ company: { code: companyCode } }, commissionScope(actor.scope), ...commissionListWhere(filter)] },
            include: COMMISSION_INCLUDE,
            orderBy: { code: "desc" },
        });
        return rows.map(toCommissionRow);
    }

    // ---------- Made by the activation (inside ITS transaction) ----------

    // The text for the activation's ONE audit row, or null when there is no commission
    async createForActivation(tx: Tx, lease: CommissionLease, onRenewal: boolean, actor: { userId: string | null; name: string }): Promise<string | null> {
        if (!lease.agentPartyId || !lease.commissionBasis || !lease.commissionPayer) return null;
        if (lease.renewalOfId && !onRenewal) return null;
        const value = toNum(lease.commissionValue) ?? 0;
        const amount = commissionAmount(lease.commissionBasis, value, toNum(lease.monthlyRent) ?? 0);
        if (amount <= 0) return null;
        const code = await nextLeasingCode((a) => tx.commission.findFirst(a), lease.companyId, "COM-", 6);
        await tx.commission.create({
            data: { companyId: lease.companyId, code, contractId: lease.id, agentPartyId: lease.agentPartyId, payer: lease.commissionPayer, basis: lease.commissionBasis, value, amount, createdById: actor.userId, createdByName: actor.name },
        });
        await addEvent(tx, lease.companyId, { contractId: lease.id }, "OWNER_BILLING", `Commission ${code} due: ${qar(amount)} (${commissionTermsText(lease.commissionBasis, value)}), paid by the ${PAYER_LABEL[lease.commissionPayer].toLowerCase()}`, actor);
        return `commission ${code} due`;
    }

    // ---------- Flow ----------

    async approve(companyCode: string, userId: string, id: string) {
        const { actor, commission } = await this.load(companyCode, userId, id);
        const { commissionFourEyes } = await this.settings.getSetting(companyCode, "leasing");
        const problem = commissionApproverProblem(commissionFourEyes, commission.createdById, actor.userId);
        if (problem) throw new ForbiddenException(problem);
        await this.move(commission, "APPROVED", actor, { approvedById: actor.userId, approvedByName: actor.name, approvedAt: new Date() }, "approved");
        return { ok: true };
    }

    async pay(companyCode: string, userId: string, id: string, dto: PayCommissionDto) {
        const { actor, commission } = await this.load(companyCode, userId, id);
        if (dto.paidOn > plain(await this.settings.companyToday(companyCode))!) throw new BadRequestException("The date can't be in the future");
        await this.move(
            commission,
            "PAID",
            actor,
            { paidOn: toDateCol(dto.paidOn), method: dto.method, reference: dto.reference || null, paidById: actor.userId, paidByName: actor.name },
            `paid to ${commission.agentParty.name} on ${dto.paidOn}${dto.reference ? ` (${dto.reference})` : ""}`,
        );
        return { ok: true };
    }

    async cancel(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        const { actor, commission } = await this.load(companyCode, userId, id);
        await this.move(commission, "CANCELLED", actor, { cancelReason: dto.reason, cancelledById: actor.userId, cancelledByName: actor.name, cancelledAt: new Date() }, `cancelled: ${dto.reason}`);
        return { ok: true };
    }

    // ---------- Private ----------

    private async load(companyCode: string, userId: string, id: string): Promise<{ actor: Actor; commission: CommissionRow }> {
        const actor = await this.scopes.actor(userId);
        const commission = await this.prisma.commission.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, commissionScope(actor.scope)] }, include: COMMISSION_INCLUDE });
        if (!commission) throw new NotFoundException("Commission not found");
        return { actor, commission };
    }

    // Flow check → lock the lease → conditional update → timeline + ONE audit row
    private async move(c: CommissionRow, to: CommissionStatus, actor: Actor, data: Prisma.CommissionUncheckedUpdateManyInput, message: string) {
        const problem = commissionMoveProblem(c.status, to);
        if (problem) throw new ConflictException(problem);
        if (to === "CANCELLED" && c.invoice) throw new ConflictException(`${c.code} is on owner invoice ${c.invoice.code} — cancel or void that invoice first`);
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, c.contractId);
            // Cancelling: still not billed (an invoice generated at this moment wins → 409)
            const moved = await tx.commission.updateMany({ where: { id: c.id, status: c.status, updatedAt: c.updatedAt, ...(to === "CANCELLED" ? { invoiceId: null } : {}) }, data: { ...data, status: to } });
            if (moved.count === 0) throw new ConflictException("This commission was just changed by someone else — reload and try again");
            const text = `Commission ${c.code} (${qar(c.amount)}) ${message}`;
            await addEvent(tx, c.companyId, { contractId: c.contractId }, "OWNER_BILLING", text, actor);
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.commission,
                entityId: c.id,
                entityCode: c.code,
                summary: `${c.contract.code}: ${text}`,
                changes: { status: { from: COMMISSION_STATUS_LABEL[c.status], to: COMMISSION_STATUS_LABEL[to] } },
                places: c.contract.units.map((u) => ({ buildingId: c.contract.buildingId, unitId: u.unit.id })),
            });
        });
    }
}

// List / contract card row: amounts as numbers, dates "YYYY-MM-DD"
function toCommissionRow(c: CommissionRow) {
    const value = toNum(c.value)!;
    return {
        id: c.id,
        code: c.code,
        status: c.status,
        payer: c.payer,
        termsText: commissionTermsText(c.basis, value),
        amount: toNum(c.amount)!,
        agent: c.agentParty,
        contractId: c.contract.id,
        contractCode: c.contract.code,
        renewal: !!c.contract.renewalOfId,
        tenantName: c.contract.tenantParty?.name ?? "",
        ownerName: c.contract.ownerParty.name,
        unitNumber: c.contract.units.map((u) => u.unit.number).join(", "),
        buildingId: c.contract.buildingId,
        buildingName: c.contract.building.name,
        invoice: c.invoice, // payer OWNER: billed on it (null = not yet)
        approvedByName: c.approvedByName,
        paidOn: plain(c.paidOn),
        method: c.method,
        reference: c.reference,
        paidByName: c.paidByName,
        cancelReason: c.cancelReason,
        createdByName: c.createdByName,
        createdAt: c.createdAt,
    };
}
