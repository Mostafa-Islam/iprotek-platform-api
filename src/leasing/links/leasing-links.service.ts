/**
 * File: src/leasing/links/leasing-links.service.ts
 * Purpose: What Leasing offers to other modules through the core ModuleLinks: proposed deposit deductions (Step 43, DepositClaimsService)
 *          and the yearly rent of residents' active leases (Step 44: card tiers by lease value).
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { ModuleLinks, type DeductionProposal, type LeasingLink } from "../../module-links/module-links.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { DepositClaimsService } from "../deposits/deposit-claims.service.js";

type Tx = Prisma.TransactionClient;

@Injectable()
export class LeasingLinksService implements LeasingLink, OnModuleInit {
    constructor(
        private readonly prisma: PrismaService,
        private readonly claims: DepositClaimsService,
        private readonly links: ModuleLinks,
    ) { }

    onModuleInit() {
        this.links.register("leasing", this);
    }

    proposeDeduction(tx: Tx, input: DeductionProposal) {
        return this.claims.proposeDeduction(tx, input);
    }

    // Monthly rent × 12 of the ACTIVE lease where the resident is the Master Tenant; several → the sum
    async yearlyRents(companyId: string, residentIds: string[], tx?: Tx): Promise<Map<string, number>> {
        const rows = await (tx ?? this.prisma).contract.findMany({ where: { companyId, kind: "TENANT_LEASE", status: "ACTIVE", residentId: { in: residentIds }, monthlyRent: { not: null } }, select: { residentId: true, monthlyRent: true } });
        const map = new Map<string, number>();
        for (const r of rows) map.set(r.residentId!, (map.get(r.residentId!) ?? 0) + Number(r.monthlyRent) * 12);
        return map;
    }
}
