/**
 * File: src/leasing/deposits/deposit-claims.service.ts
 * Purpose: Deposit deductions proposed by another module (Step 43: a damaged item of a move-out form), offered through the core
 *          ModuleLinks. A claim moves NO money: the settlement dialog shows it as a suggested line (DepositsService checks and links
 *          it), then the normal approve → pay-out steps apply.
 *          - propose: the tenant's newest lease of the unit; its deposit must be held and not under settlement (409)
 *          - free = not dismissed and not used by a settlement that isn't rejected (freeClaimWhere, the ONE rule)
 *          - dismiss (rent.edit, reason): the office decided not to deduct it
 */
import { ConflictException, Injectable, NotFoundException, type OnModuleInit } from "@nestjs/common";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { ModuleLinks, type DeductionProposal, type LeasingLink } from "../../module-links/module-links.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { contractScopeFilter } from "../leasing-scope.js";
import type { ReasonDto } from "../leasing.schema.js";
import { qar } from "../rent/money.js";
import { lockContract } from "../rent/rent-scope.js";

type Tx = Prisma.TransactionClient;

export const freeClaimWhere: Prisma.DepositClaimWhereInput = { dismissedAt: null, deductions: { none: { settlement: { is: { status: { not: "REJECTED" } } } } } };

@Injectable()
export class DepositClaimsService implements LeasingLink, OnModuleInit {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly links: ModuleLinks,
    ) { }

    onModuleInit() {
        this.links.register("leasing", this);
    }

    async proposeDeduction(tx: Tx, p: DeductionProposal) {
        const lease = p.residentId
            ? await tx.contract.findFirst({
                  where: { companyId: p.companyId, kind: "TENANT_LEASE", residentId: p.residentId, units: { some: { unitId: p.unitId } }, status: { in: ["ACTIVE", "TERMINATED", "EXPIRED"] } },
                  orderBy: { startDate: "desc" },
                  select: { id: true, code: true, buildingId: true },
              })
            : null;
        if (!lease) throw new ConflictException("This resident has no lease of this unit — there is no deposit to deduct from");
        await lockContract(tx, lease.id); // a settlement asked at the same moment waits
        const deposit = await tx.deposit.findUnique({ where: { contractId: lease.id }, select: { status: true, heldAmount: true, settlements: { where: { closedAt: null }, select: { id: true } } } });
        if (!deposit || deposit.status !== "HELD" || Number(deposit.heldAmount) <= 0) throw new ConflictException(`No deposit is held for ${lease.code}`);
        if (deposit.settlements.length) throw new ConflictException(`The deposit of ${lease.code} is already being settled — reject that refund first to add this deduction`);

        const claim = await tx.depositClaim.create({
            data: { companyId: p.companyId, contractId: lease.id, sourceType: p.sourceType, sourceId: p.sourceId, sourceCode: p.sourceCode, reason: p.reason, amount: p.amount, createdById: p.by.userId, createdByName: p.by.name },
            select: { id: true },
        });
        await this.audit.log(tx, {
            action: "CREATE",
            entityType: AUDIT_ENTITY.leaseDeposit,
            entityId: claim.id,
            entityCode: lease.code,
            summary: `Proposed a deposit deduction of ${qar(p.amount)} on ${lease.code} from ${p.sourceCode}: ${p.reason}`,
            places: [{ buildingId: lease.buildingId, unitId: p.unitId }],
        });
        return { id: claim.id, contractCode: lease.code };
    }

    async dismiss(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        const actor = await this.scopes.actor(userId);
        const claim = await this.prisma.depositClaim.findFirst({ where: { id, company: { code: companyCode }, contract: { is: contractScopeFilter(actor.scope) } }, include: { contract: { select: { code: true, buildingId: true } } } });
        if (!claim) throw new NotFoundException("Proposed deduction not found");
        await this.prisma.$transaction(async (tx) => {
            await lockContract(tx, claim.contractId);
            const done = await tx.depositClaim.updateMany({ where: { AND: [{ id }, freeClaimWhere] }, data: { dismissedAt: new Date(), dismissedBy: actor.name, dismissReason: dto.reason } });
            if (done.count === 0) throw new ConflictException("This deduction was already used or dismissed — reload the page");
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.leaseDeposit,
                entityId: id,
                entityCode: claim.contract.code,
                summary: `Dismissed the proposed deduction of ${qar(Number(claim.amount))} on ${claim.contract.code} (${claim.sourceCode}): ${dto.reason}`,
                places: [{ buildingId: claim.contract.buildingId }],
            });
        });
        return { ok: true };
    }
}
