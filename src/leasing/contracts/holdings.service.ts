/**
 * File: src/leasing/contracts/holdings.service.ts
 * Purpose: THE "no overlap" check of the Leasing module (Step 38), used by offers and contracts:
 *          - a unit can't have two tenant leases (DRAFT / SIGNED / ACTIVE) or a lease and a submitted offer (waiting /
 *            approved / accepted) for overlapping dates (both days included; a notice ends the hold at its planned end)
 *          - a building's management agreements (DRAFT / SIGNED / ACTIVE) can't overlap on the same units; no units =
 *            the whole building, which overlaps every unit of it
 *          Always inside the caller's transaction and AFTER the lock (lockUnits / lockBuilding in leasing-scope.ts), so
 *          two writers are checked one after the other (→ 409). The pure part is findOverlap() in lease-rules.ts.
 */
import { ConflictException, Injectable } from "@nestjs/common";
import { HOLDING_CONTRACT_STATUSES, HOLDING_OFFER_STATUSES } from "../leasing-status.js";
import { lockBuilding, lockUnits, plain, type Tx } from "../leasing-scope.js";
import { findOverlap, holdingEnd, type Holding } from "./lease-rules.js";

type Period = { startDate: string; endDate: string };

@Injectable()
export class HoldingsService {
    // A tenant lease / offer for ONE unit: lock the unit, then refuse any other holder for overlapping dates
    async assertUnitFree(
        tx: Tx,
        wanted: Period & { unitId: string; unitNumber: string },
        except: { offerId?: string | null; contractIds?: string[] } = {},
    ) {
        await lockUnits(tx, [wanted.unitId]);

        // Leases on this unit (the contract being written and the one it renews are left out)
        const contracts = await tx.contract.findMany({
            where: {
                kind: "TENANT_LEASE",
                status: { in: HOLDING_CONTRACT_STATUSES },
                units: { some: { unitId: wanted.unitId } },
                ...(except.contractIds?.length ? { id: { notIn: except.contractIds } } : {}),
            },
            select: { code: true, startDate: true, endDate: true, plannedEndDate: true },
        });
        const leases: Holding[] = contracts.map((c) => {
            const endDate = plain(c.endDate)!;
            return { code: c.code, startDate: plain(c.startDate)!, endDate: holdingEnd({ endDate, plannedEndDate: plain(c.plannedEndDate) }), unitIds: [wanted.unitId] };
        });
        const lease = findOverlap({ ...wanted, unitIds: [wanted.unitId] }, leases);
        if (lease) throw new ConflictException(`Unit ${wanted.unitNumber} already has lease ${lease.code} for these dates (${lease.startDate} → ${lease.endDate})`);

        // Submitted offers on this unit (the offer a contract comes from is left out)
        const offers = await tx.leaseOffer.findMany({
            where: { unitId: wanted.unitId, status: { in: HOLDING_OFFER_STATUSES }, ...(except.offerId ? { id: { not: except.offerId } } : {}) },
            select: { code: true, startDate: true, endDate: true },
        });
        const offer = findOverlap(
            { ...wanted, unitIds: [wanted.unitId] },
            offers.map((o) => ({ code: o.code, startDate: plain(o.startDate)!, endDate: plain(o.endDate)!, unitIds: [wanted.unitId] })),
        );
        if (offer) throw new ConflictException(`Unit ${wanted.unitNumber} has offer ${offer.code} for these dates (${offer.startDate} → ${offer.endDate}) — withdraw it first`);
    }

    // A management agreement: lock the building, then refuse another agreement on the same units for overlapping dates
    async assertManagementFree(tx: Tx, wanted: Period & { buildingId: string; unitIds: string[] }, exceptContractIds: string[] = []) {
        await lockBuilding(tx, wanted.buildingId);
        const rows = await tx.contract.findMany({
            where: {
                kind: "MANAGEMENT",
                buildingId: wanted.buildingId,
                status: { in: HOLDING_CONTRACT_STATUSES },
                ...(exceptContractIds.length ? { id: { notIn: exceptContractIds } } : {}),
            },
            select: { code: true, startDate: true, endDate: true, plannedEndDate: true, units: { select: { unitId: true } } },
        });
        const holders: Holding[] = rows.map((c) => {
            const endDate = plain(c.endDate)!;
            return { code: c.code, startDate: plain(c.startDate)!, endDate: holdingEnd({ endDate, plannedEndDate: plain(c.plannedEndDate) }), unitIds: c.units.map((u) => u.unitId) };
        });
        const clash = findOverlap(wanted, holders);
        if (clash) {
            const what = clash.unitIds.length === 0 ? "the whole building" : "some of these units";
            throw new ConflictException(`Management agreement ${clash.code} already covers ${what} for these dates (${clash.startDate} → ${clash.endDate})`);
        }
    }
}
