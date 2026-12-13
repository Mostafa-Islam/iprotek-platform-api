/**
 * File: src/facilities/history/facility-history.source.ts
 * Purpose: History source "facilities" (MODULE "facilities", Step 37): registered in the core HistoryRegistry (core never
 *          imports this file); runs only when the company has the module. Bookings of the facilities IN the place — the
 *          unit history of a common area shows its facility's bookings, a building history every facility of the
 *          building — starting in the period, newest first. Needs facilities.view + the booking scope (assigned = my
 *          buildings, own = bookings I made). Status filter: booking statuses only. No summary cards of its own.
 *          (A resident's own unit doesn't list their bookings of the building's facilities — the history is about places.)
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import type { FacilityBookingStatus } from "../../generated/prisma/client.js";
import { actorCan } from "../../auth/data-scope.js";
import { HistoryRegistry } from "../../history/history-registry.js";
import { wantsType, type HistoryContext, type HistorySource, type HistorySourceResult } from "../../history/history.types.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { BOOKING_STATUS_LABEL } from "../bookings/booking-status.js";
import { bookingScopeFilter } from "../facility-scope.js";
import { bookingEvent } from "./history-events.js";

const STATUSES = Object.keys(BOOKING_STATUS_LABEL) as FacilityBookingStatus[];

@Injectable()
export class FacilityHistorySource implements HistorySource, OnModuleInit {
    readonly key = "facilities";
    readonly module = "facilities";
    readonly types = ["booking"] as const;

    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: HistoryRegistry, // core: this source registers itself
    ) { }

    onModuleInit() {
        this.registry.register(this);
    }

    async collect(ctx: HistoryContext): Promise<HistorySourceResult> {
        if (!actorCan(ctx.actor, "facilities.view") || !wantsType(ctx, "booking")) return { events: [] };
        const statuses = ctx.status ? STATUSES.filter((s) => ctx.status!.includes(s)) : null;
        if (statuses?.length === 0) return { events: [] };

        const rows = await this.prisma.facilityBooking.findMany({
            where: {
                AND: [
                    { companyId: ctx.place.companyId, startsAt: ctx.range },
                    ctx.place.unitId ? { facility: { is: { unitId: ctx.place.unitId } } } : { facility: { is: { buildingId: ctx.place.buildingId } } },
                    bookingScopeFilter(ctx.actor.scope),
                    statuses ? { status: { in: statuses } } : {},
                ],
            },
            select: {
                id: true,
                code: true,
                status: true,
                startsAt: true,
                endsAt: true,
                residentName: true,
                pax: true,
                unit: { select: { number: true } },
                facility: { select: { id: true, name: true, unitId: true, level: { select: { code: true } }, unit: { select: { number: true } } } },
            },
            orderBy: [{ startsAt: "desc" }, { id: "desc" }],
            take: ctx.limit + 1,
        });
        return { events: rows.slice(0, ctx.limit + 1).map((r) => bookingEvent(r, ctx.place, ctx.tz)), more: rows.length > ctx.limit };
    }
}
