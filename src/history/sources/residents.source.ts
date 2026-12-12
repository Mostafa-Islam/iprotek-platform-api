/**
 * File: src/history/sources/residents.source.ts
 * Purpose: History source "residents" (CORE): moved in / moved out, from ResidentStay (written only by
 *          ResidentsService). Needs residents.view (else no events and no counts). Stays have plain dates →
 *          all-day events at midnight in the company time zone. Residents have no status → none under a status filter.
 *          Building history: every unit of the building, with the unit as the place.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import type { Prisma, ResidentType } from "../../generated/prisma/client.js";
import { actorCan } from "../../auth/data-scope.js";
import { zonedMidnight } from "../../common/time-zone.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { HistoryRegistry } from "../history-registry.js";
import { wantsType, type HistoryContext, type HistoryEvent, type HistorySource, type HistorySourceResult } from "../history.types.js";

// Resident type labels (same words as the Users page)
const TYPE_LABEL: Record<ResidentType, string> = { owner: "Unit Owner", member: "Unit Member", master_tenant: "Master Tenant", tenant_member: "Tenant Member" };

// The stay columns an event needs
const STAY_SELECT = {
    id: true,
    residentName: true,
    type: true,
    unitId: true,
    movedInOn: true,
    movedOutOn: true,
    unit: { select: { number: true, level: { select: { code: true } } } },
} satisfies Prisma.ResidentStaySelect;
type StayRow = Prisma.ResidentStayGetPayload<{ select: typeof STAY_SELECT }>;

@Injectable()
export class ResidentsHistorySource implements HistorySource, OnModuleInit {
    readonly key = "residents";
    readonly types = ["resident"] as const;

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: HistoryRegistry,
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async collect(ctx: HistoryContext): Promise<HistorySourceResult> {
        if (!actorCan(ctx.actor, "residents.view")) return { events: [] };

        // Stays of the place; plain-date period (inclusive)
        const place: Prisma.ResidentStayWhereInput = { companyId: ctx.place.companyId, ...(ctx.place.unitId ? { unitId: ctx.place.unitId } : { buildingId: ctx.place.buildingId }) };
        const inPeriod = { gte: plain(ctx.from), lte: plain(ctx.to) };
        const movedInWhere = { ...place, movedInOn: inPeriod };
        const movedOutWhere = { ...place, movedOutOn: inPeriod };

        // The cards ignore the type / status filters
        const [movedIn, movedOut] = await Promise.all([this.prisma.residentStay.count({ where: movedInWhere }), this.prisma.residentStay.count({ where: movedOutWhere })]);
        const summary = { movedIn, movedOut };
        if (!wantsType(ctx, "resident") || ctx.status) return { events: [], summary };

        const take = ctx.limit + 1;
        const [ins, outs] = await Promise.all([
            this.prisma.residentStay.findMany({ where: movedInWhere, select: STAY_SELECT, orderBy: [{ movedInOn: "desc" }, { id: "desc" }], take }),
            this.prisma.residentStay.findMany({ where: movedOutWhere, select: STAY_SELECT, orderBy: [{ movedOutOn: "desc" }, { id: "desc" }], take }),
        ]);
        const events = [...ins.map((s) => toEvent(s, "moved-in", ctx)), ...outs.map((s) => toEvent(s, "moved-out", ctx))];
        return { events, summary, more: ins.length > ctx.limit || outs.length > ctx.limit };
    }
}

// One stay → a moved-in or moved-out event
export function toEvent(s: StayRow, kind: "moved-in" | "moved-out", ctx: Pick<HistoryContext, "tz" | "place">): HistoryEvent {
    const day = (kind === "moved-in" ? s.movedInOn : s.movedOutOn!).toISOString().slice(0, 10);
    return {
        id: `residents:${s.id}:${kind}`,
        type: "resident",
        kind,
        at: zonedMidnight(day, ctx.tz).toISOString(),
        allDay: true,
        title: `${s.residentName} (${TYPE_LABEL[s.type]}) moved ${kind === "moved-in" ? "in" : "out"}`,
        code: s.unit.number,
        place: ctx.place.kind === "building" ? { label: `${s.unit.level.code} / ${s.unit.number}`, href: `/locations/units/${s.unitId}` } : null,
    };
}

// "YYYY-MM-DD" → UTC midnight (Prisma @db.Date)
const plain = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
