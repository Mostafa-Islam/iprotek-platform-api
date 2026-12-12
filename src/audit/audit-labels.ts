/**
 * File: src/audit/audit-labels.ts
 * Purpose: Readable values for audit "changes" (CORE): the log shows "PRL / 03 / U-0301" and category names,
 *          never raw ids. Services call these only when such a field really changed (one small query).
 */
import type { Db } from "../common/db.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { AuditChanges } from "./audit-redact.js";

// A place (building / level / unit ids) as stored on assets, work orders, PPM plans, stores
export type PlaceIds = { buildingId?: string | null; levelId?: string | null; unitId?: string | null };

// "PRL / 03 / U-0301" (only the parts that are set). One query after another, never Promise.all: `db` may be a
// transaction, whose single connection can't run two queries at once (pg: "already executing a query").
export async function placeLabel(db: Db | Prisma.TransactionClient, place: PlaceIds): Promise<string | null> {
    if (!place.buildingId) return null;
    const building = await db.building.findUnique({ where: { id: place.buildingId }, select: { code: true } });
    const level = place.levelId ? await db.level.findUnique({ where: { id: place.levelId }, select: { code: true } }) : null;
    const unit = place.unitId ? await db.unit.findUnique({ where: { id: place.unitId }, select: { number: true } }) : null;
    return [building?.code, level?.code, unit?.number].filter(Boolean).join(" / ");
}

// Replaces buildingId / levelId / unitId entries of a diff by ONE readable "place" entry
export async function withPlaceLabel(db: Db | Prisma.TransactionClient, changes: AuditChanges, before: PlaceIds, after: PlaceIds) {
    const keys = ["buildingId", "levelId", "unitId"] as const;
    if (!keys.some((k) => k in changes)) return changes;
    for (const k of keys) delete changes[k];
    changes.place = { from: await placeLabel(db, before), to: await placeLabel(db, after) };
    return changes;
}

// Replaces an id entry (e.g. categoryId) by a readable one (e.g. category: "HVAC" → "Plumbing")
export async function withNameLabel(
    changes: AuditChanges,
    idField: string,
    label: string,
    nameOf: (id: string) => Promise<string | null | undefined>,
) {
    const change = changes[idField];
    if (!change || change === "changed") return changes;
    delete changes[idField];
    const name = async (id: unknown) => (typeof id === "string" ? ((await nameOf(id)) ?? null) : null);
    changes[label] = { from: await name(change.from), to: await name(change.to) };
    return changes;
}
