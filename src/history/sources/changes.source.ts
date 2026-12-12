/**
 * File: src/history/sources/changes.source.ts
 * Purpose: History source "changes" (CORE): changes of the place's own records from the audit log — the unit
 *          (unit history), or the building, its levels and its units (building history). Needs audit-log.view (same
 *          rule as the Change History tabs). Rows are found by entityId (older rows) or by the place columns
 *          (buildingIds / unitIds, Step 31 — also finds levels / units deleted since). Other records' rows
 *          (work orders, assets, residents) are NOT repeated here: their own sources show them.
 *          Audit rows have no status → none under a status filter.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { actorCan } from "../../auth/data-scope.js";
import { displayActorName } from "../../audit/audit-logs.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { HistoryRegistry } from "../history-registry.js";
import { wantsType, type HistoryContext, type HistoryEvent, type HistorySource, type HistorySourceResult } from "../history.types.js";

// The audit columns an event needs
const ROW_SELECT = { id: true, action: true, entityType: true, entityId: true, entityCode: true, summary: true, actorName: true, actorType: true, createdAt: true } satisfies Prisma.AuditLogSelect;
type ChangeRow = Prisma.AuditLogGetPayload<{ select: typeof ROW_SELECT }>;

@Injectable()
export class ChangesHistorySource implements HistorySource, OnModuleInit {
    readonly key = "changes";
    readonly types = ["change"] as const;

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: HistoryRegistry,
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async collect(ctx: HistoryContext): Promise<HistorySourceResult> {
        if (!actorCan(ctx.actor, "audit-log.view") || !wantsType(ctx, "change") || ctx.status) return { events: [] };

        const rows = await this.prisma.auditLog.findMany({
            where: { AND: [{ companyId: ctx.place.companyId, createdAt: ctx.range }, await this.placeWhere(ctx)] },
            select: ROW_SELECT,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: ctx.limit + 1,
        });
        return { events: rows.map((r) => toEvent(r, ctx)), more: rows.length > ctx.limit };
    }

    // Rows of the unit / of the building, its levels and units (current ones by id, any one by the place columns)
    private async placeWhere(ctx: HistoryContext): Promise<Prisma.AuditLogWhereInput> {
        const { place } = ctx;
        if (place.unitId) return { entityType: AUDIT_ENTITY.unit, OR: [{ entityId: place.unitId }, { unitIds: { has: place.unitId } }] };

        const [levels, units] = await Promise.all([
            this.prisma.level.findMany({ where: { buildingId: place.buildingId }, select: { id: true } }),
            this.prisma.unit.findMany({ where: { buildingId: place.buildingId }, select: { id: true } }),
        ]);
        return {
            entityType: { in: [AUDIT_ENTITY.building, AUDIT_ENTITY.level, AUDIT_ENTITY.unit] },
            OR: [
                { entityType: AUDIT_ENTITY.building, entityId: place.buildingId },
                { entityType: AUDIT_ENTITY.level, entityId: { in: levels.map((l) => l.id) } },
                { entityType: AUDIT_ENTITY.unit, entityId: { in: units.map((u) => u.id) } },
                { buildingIds: { has: place.buildingId } },
            ],
        };
    }
}

// One audit row → a "change" event (building history: a unit row links to that unit)
export function toEvent(r: ChangeRow, ctx: Pick<HistoryContext, "place">): HistoryEvent {
    const unitRow = ctx.place.kind === "building" && r.entityType === AUDIT_ENTITY.unit && r.entityId && r.action !== "DELETE";
    return {
        id: `changes:${r.id}:${r.action.toLowerCase()}`,
        type: "change",
        kind: r.action.toLowerCase(),
        at: r.createdAt.toISOString(),
        title: r.summary,
        code: r.entityCode,
        place: unitRow ? { label: r.entityCode ?? "Unit", href: `/locations/units/${r.entityId}` } : null,
        who: displayActorName(r.actorName, r.actorType),
    };
}
