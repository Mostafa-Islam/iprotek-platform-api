/**
 * File: src/leasing/links/lease-tools.service.ts
 * Purpose: What Leasing offers to the chats of residents (Step 44, core ResidentToolRegistry): a summary of the resident's OWN active lease.
 *          Amounts only when the company's assistant setting allows it (ctx.showAmounts).
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { z } from "zod";
import { PrismaService } from "../../prisma/prisma.service.js";
import { ResidentToolRegistry, type ReadTool } from "../../resident-tools/resident-tools.js";

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

@Injectable()
export class LeaseToolsService implements OnModuleInit {
    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: ResidentToolRegistry, // core
    ) { }

    onModuleInit() {
        this.registry.register(this.lease);
    }

    private readonly lease: ReadTool = {
        kind: "read",
        name: "my_lease",
        description: "The resident's own lease: dates, notice period, renewal terms (amounts only if the office allows it)",
        module: "leasing",
        input: z.object({}),
        run: async (ctx) => {
            const rows = await this.prisma.contract.findMany({
                where: { companyId: ctx.companyId, kind: "TENANT_LEASE", status: "ACTIVE", residentId: { in: ctx.homes.map((h) => h.residentId) } },
                select: { code: true, startDate: true, endDate: true, noticeMonths: true, noticeGivenOn: true, plannedEndDate: true, renewalTerms: true, monthlyRent: true, paymentFrequency: true, units: { select: { unit: { select: { number: true } } } } },
            });
            if (rows.length === 0) return { lease: null, note: "No active lease in this person's name (owners and family members have none)" };
            return rows.map((c) => ({
                code: c.code,
                unit: c.units.map((u) => u.unit.number).join(", "),
                from: day(c.startDate),
                to: day(c.endDate),
                noticeMonths: c.noticeMonths,
                noticeGivenOn: day(c.noticeGivenOn),
                plannedEnd: day(c.plannedEndDate),
                renewalTerms: c.renewalTerms,
                ...(ctx.showAmounts ? { monthlyRentQar: c.monthlyRent && Number(c.monthlyRent), paid: c.paymentFrequency } : { amounts: "Not shown here — the office can tell them" }),
            }));
        },
    };
}
