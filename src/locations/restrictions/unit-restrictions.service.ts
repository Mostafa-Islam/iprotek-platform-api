/**
 * File: src/locations/restrictions/unit-restrictions.service.ts
 * Purpose: What a unit may not do now (CORE, Step 40) — today only "no new facility bookings". One module sets it, another
 *          reads it, and neither imports the other (CLAUDE.md §5-3): the office by hand (facilities, source MANUAL) and the
 *          rent arrears rule (leasing, source ARREARS).
 *          - the ONLY place that writes UnitRestriction, always in the CALLER's transaction; the caller writes the audit row
 *          - one row per unit, kind and SOURCE: clearing one source never touches the other one
 *          - set() / clear() answer whether something really changed (no change → no audit row)
 */
import { Injectable } from "@nestjs/common";
import type { Prisma, UnitRestrictionKind, UnitRestrictionSource } from "../../generated/prisma/client.js";
import type { Db } from "../../common/db.js";
import { PrismaService } from "../../prisma/prisma.service.js";

export type RestrictionKey = { unitId: string; kind: UnitRestrictionKind; source: UnitRestrictionSource };

const RESTRICTION_SELECT = {
    id: true,
    source: true,
    reason: true,
    since: true,
    createdByName: true,
    unit: { select: { id: true, number: true, buildingId: true, building: { select: { code: true, name: true } } } },
} satisfies Prisma.UnitRestrictionSelect;

@Injectable()
export class UnitRestrictionsService {
    constructor(private readonly prisma: PrismaService) { }

    // ---------- Reads ----------

    // The rows of one company (newest first); "where" = the caller's data scope and filters
    list(companyCode: string, kind: UnitRestrictionKind, where: Prisma.UnitRestrictionWhereInput = {}) {
        return this.prisma.unitRestriction.findMany({ where: { AND: [{ company: { code: companyCode }, kind }, where] }, orderBy: { since: "desc" }, select: RESTRICTION_SELECT });
    }

    count(companyCode: string, kind: UnitRestrictionKind, where: Prisma.UnitRestrictionWhereInput = {}) {
        return this.prisma.unitRestriction.count({ where: { AND: [{ company: { code: companyCode }, kind }, where] } });
    }

    find(companyCode: string, id: string) {
        return this.prisma.unitRestriction.findFirst({ where: { id, company: { code: companyCode } }, select: RESTRICTION_SELECT });
    }

    // Why the unit is restricted (every source, the office's own reason first), or null
    async reasonFor(unitId: string, kind: UnitRestrictionKind): Promise<string | null> {
        const rows = await this.prisma.unitRestriction.findMany({ where: { unitId, kind }, orderBy: { source: "asc" }, select: { reason: true } });
        return rows.length ? rows.map((r) => r.reason).join(" · ") : null;
    }

    // The rent arrears reason only (Step 43: Resident Services may refuse new requests too), or null
    async arrearsReason(unitId: string): Promise<string | null> {
        const row = await this.prisma.unitRestriction.findFirst({ where: { unitId, source: "ARREARS" }, select: { reason: true } });
        return row?.reason ?? null;
    }

    // ---------- Writes (inside the caller's transaction) ----------

    // Returns the new row's id, or null when this source already restricts the unit
    async set(db: Db, row: RestrictionKey & { companyId: string; reason: string; createdById: string | null; createdByName: string }): Promise<string | null> {
        // ON CONFLICT DO NOTHING: two writers at the same moment never break the caller's transaction
        const made = await db.unitRestriction.createManyAndReturn({ data: [row], skipDuplicates: true, select: { id: true } });
        return made[0]?.id ?? null;
    }

    // Returns the removed reason, or null when this source didn't restrict the unit
    async clear(db: Db, key: RestrictionKey): Promise<string | null> {
        const row = await db.unitRestriction.findUnique({ where: { unitId_kind_source: key }, select: { id: true, reason: true } });
        if (!row) return null;
        const gone = await db.unitRestriction.deleteMany({ where: { id: row.id } });
        return gone.count ? row.reason : null;
    }
}
