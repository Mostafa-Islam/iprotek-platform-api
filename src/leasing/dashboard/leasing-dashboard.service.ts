/**
 * File: src/leasing/dashboard/leasing-dashboard.service.ts
 * Purpose: Leasing & Contracts widgets of the home dashboard (Step 38c). Each section needs the permission of the list it
 *          summarises and returns only what the user may see — built from the lists' OWN filters, so every number matches
 *          the list it links to (no new formulas):
 *          - offersToApprove (leasing.approve) = /leasing/offers?view=to-approve (offerListWhere), oldest submitted first
 *          - expiring (leasing.view) = /contracts?expiring=30|60|90|ended (contractListWhere → expiringWhere, THE expiry
 *            rule) + the 5 that need attention first (ended, then ending soonest)
 *          - units (leasing.view) = /leasing/units?state=… (the units list's own state rule, LeasableUnitsService)
 *          No section for the user → left out (the widget renders nothing).
 */
import { Injectable } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { actorCan, DataScopeService } from "../../auth/data-scope.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { expiryInfo, holdingEnd } from "../contracts/lease-rules.js";
import { contractListWhere, contractScopeFilter, offerListWhere, offerScopeFilter, plain, toNum } from "../leasing-scope.js";
import { LeasableUnitsService } from "../units/leasable-units.service.js";
import { UNIT_LEASING_STATES } from "../units/leasable-unit.schema.js";

// Rows per list
const TOP = 5;
const BANDS = ["30", "60", "90", "ended"] as const;

@Injectable()
export class LeasingDashboardService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: permissions + scope
        private readonly settings: SettingsService, // core: company today
        private readonly units: LeasableUnitsService, // same module: the units list (its state rule)
    ) { }

    async dashboard(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const today = plain(await this.settings.companyToday(companyCode))!;
        const company = { company: { code: companyCode } };

        // ---------- Offers waiting for approval (the Offers page's "To approve" view) ----------
        let offersToApprove;
        if (actorCan(actor, "leasing.approve")) {
            const where: Prisma.LeaseOfferWhereInput = { AND: [company, offerScopeFilter(actor.scope), ...offerListWhere({ view: "to-approve" }, today)] };
            const [count, rows] = await Promise.all([
                this.prisma.leaseOffer.count({ where }),
                this.prisma.leaseOffer.findMany({
                    where,
                    orderBy: { submittedAt: "asc" },
                    take: TOP,
                    select: { id: true, code: true, monthlyRent: true, askingRent: true, freeMonths: true, submittedAt: true, unit: { select: { number: true } }, building: { select: { name: true } }, enquiry: { select: { prospectName: true } } },
                }),
            ]);
            offersToApprove = {
                count,
                top: rows.map((o) => ({ id: o.id, code: o.code, unitNumber: o.unit.number, buildingName: o.building.name, prospectName: o.enquiry.prospectName, monthlyRent: toNum(o.monthlyRent), askingRent: toNum(o.askingRent), freeMonths: o.freeMonths, submittedAt: o.submittedAt })),
            };
        }

        if (!actorCan(actor, "leasing.view")) return { offersToApprove };

        // ---------- Leases / agreements expiring (the Contracts page's ?expiring= filters) ----------
        const listWhere = (band: (typeof BANDS)[number]): Prisma.ContractWhereInput => ({ AND: [company, contractScopeFilter(actor.scope), ...contractListWhere({ expiring: band }, today)] });
        const counts = Object.fromEntries(await Promise.all(BANDS.map(async (b) => [b, await this.prisma.contract.count({ where: listWhere(b) })] as const))) as Record<(typeof BANDS)[number], number>;
        const select = {
            id: true,
            code: true,
            kind: true,
            status: true,
            startDate: true,
            endDate: true,
            plannedEndDate: true,
            monthlyRent: true,
            tenantParty: { select: { name: true } },
            ownerParty: { select: { name: true } },
            renewal: { select: { status: true } },
            units: { select: { unit: { select: { number: true } } } },
            building: { select: { name: true } },
        } satisfies Prisma.ContractSelect;
        const [ended, soon] = await Promise.all([
            this.prisma.contract.findMany({ where: listWhere("ended"), orderBy: { endDate: "asc" }, take: TOP, select }),
            this.prisma.contract.findMany({ where: listWhere("90"), orderBy: { endDate: "asc" }, take: TOP, select }),
        ]);
        const top = [...ended, ...soon].slice(0, TOP).map((c) => {
            const end = holdingEnd({ endDate: plain(c.endDate)!, plannedEndDate: plain(c.plannedEndDate) });
            return {
                id: c.id,
                code: c.code,
                kind: c.kind,
                place: c.units.length ? c.units.map((u) => u.unit.number).join(", ") : "Whole building",
                buildingName: c.building.name,
                partyName: c.tenantParty?.name ?? c.ownerParty.name,
                endDate: end,
                monthlyRent: toNum(c.monthlyRent),
                expiry: expiryInfo({ status: c.status, startDate: plain(c.startDate)!, endDate: plain(c.endDate)!, plannedEndDate: plain(c.plannedEndDate), renewalStatus: c.renewal?.status ?? null }, today),
            };
        });

        // ---------- Units by leasing state (the units list's own rule) ----------
        const rows = await this.units.findAll(companyCode, userId, {});
        const units = Object.fromEntries(UNIT_LEASING_STATES.map((s) => [s, rows.filter((u) => u.state === s).length])) as Record<(typeof UNIT_LEASING_STATES)[number], number>;

        return { offersToApprove, expiring: { counts: { d30: counts["30"], d60: counts["60"], d90: counts["90"], ended: counts.ended }, top }, units };
    }
}
