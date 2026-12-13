/**
 * File: src/facilities/facility-scope.ts
 * Purpose: Data scope and shared filters of the Facility Booking module (Step 37), in ONE place:
 *          - facilityScopeFilter / closureScopeFilter: "assigned" = my buildings; all / own → every facility
 *            (facilities are the building's shared places, like reference data)
 *          - bookingScopeFilter: "assigned" = bookings of facilities in my buildings; "own" = bookings I made
 *          - bookingListWhere(): the quick views + filters → ONE "where" for the list AND the dashboard (same numbers)
 *          - facilityClock(): the company's clock (time zone, today, week start) for the rules and the views
 *          Records outside the scope → 404 in the services.
 */
import type { Prisma } from "../generated/prisma/client.js";
import { scopeWhere, type DataScope } from "../auth/data-scope.js";
import { addDays, zonedDayRange, zonedMidnight } from "../common/time-zone.js";
import type { SettingsService } from "../settings/settings.service.js";
import { localDay, weekStartIndex } from "./bookings/booking-rules.js";
import { OPEN_BOOKING_STATUSES } from "./bookings/booking-status.js";
import { UPCOMING_DAYS, type BookingFilterDto } from "./bookings/booking.schema.js";

// Facilities the actor may see / manage
export const facilityScopeFilter = (scope: DataScope): Prisma.FacilityWhereInput =>
    scopeWhere<Prisma.FacilityWhereInput>(scope, { byBuildings: (ids) => ({ buildingId: { in: ids } }), byOwn: () => ({}) }) ?? {};

// Closures of facilities / buildings in scope
export const closureScopeFilter = (scope: DataScope): Prisma.FacilityClosureWhereInput =>
    scopeWhere<Prisma.FacilityClosureWhereInput>(scope, {
        byBuildings: (ids) => ({ OR: [{ buildingId: { in: ids } }, { facility: { is: { buildingId: { in: ids } } } }] }),
        byOwn: () => ({}),
    }) ?? {};

// Bookings in scope: assigned = the facility's building; own = bookings I made
export const bookingScopeFilter = (scope: DataScope): Prisma.FacilityBookingWhereInput =>
    scopeWhere<Prisma.FacilityBookingWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ userId }) => ({ bookedById: userId }),
    }) ?? {};

// The company's clock (company time zone)
export type FacilityClock = { tz: string; weekStart: number; now: Date; todayIso: string; todayStart: Date; tomorrowStart: Date; upcomingEnd: Date };

export async function facilityClock(settings: SettingsService, companyCode: string, now = new Date()): Promise<FacilityClock> {
    const general = await settings.getSetting(companyCode, "general");
    const tz = general.timezone;
    const todayIso = localDay(now, tz);
    return {
        tz,
        weekStart: weekStartIndex(general.weekStart),
        now,
        todayIso,
        todayStart: zonedMidnight(todayIso, tz),
        tomorrowStart: zonedMidnight(addDays(todayIso, 1), tz),
        upcomingEnd: zonedMidnight(addDays(todayIso, UPCOMING_DAYS), tz),
    };
}

// Quick views + filters → Prisma "where" parts (without company and scope)
//   to-approve = REQUESTED · today = starting today, not cancelled / rejected · upcoming = open, from now to 14 days ·
//   closure = open and flagged by a closure · ended = CONFIRMED and already over (mark completed / no-show)
export function bookingListWhere(filter: Partial<BookingFilterDto>, clock: FacilityClock): Prisma.FacilityBookingWhereInput[] {
    const view: Prisma.FacilityBookingWhereInput =
        filter.view === "to-approve"
            ? { status: "REQUESTED" }
            : filter.view === "today"
              ? { status: { notIn: ["CANCELLED", "REJECTED"] }, startsAt: { gte: clock.todayStart, lt: clock.tomorrowStart } }
              : filter.view === "upcoming"
                ? { status: { in: OPEN_BOOKING_STATUSES }, startsAt: { gte: clock.now, lt: clock.upcomingEnd } }
                : filter.view === "closure"
                  ? { closureFlag: true, closedAt: null }
                  : filter.view === "ended"
                    ? { status: "CONFIRMED", endsAt: { lte: clock.now } }
                    : {};
    const search = filter.search;
    const days = filter.from || filter.to ? zonedDayRange(filter.from, filter.to, clock.tz) : null;
    return [
        view,
        filter.status ? { status: { in: filter.status } } : {},
        filter.facilityId ? { facilityId: filter.facilityId } : {},
        filter.buildingId ? { buildingId: filter.buildingId } : {},
        filter.unitId ? { unitId: filter.unitId } : {},
        days ? { startsAt: days } : {},
        search
            ? {
                  OR: [
                      { code: { contains: search, mode: "insensitive" } },
                      { residentName: { contains: search, mode: "insensitive" } },
                      { unit: { is: { number: { contains: search, mode: "insensitive" } } } },
                      { facility: { is: { name: { contains: search, mode: "insensitive" } } } },
                  ],
              }
            : {},
    ];
}

// Decimal (or null) → number for the JSON answers
export const toNum = (d: { toString(): string } | null | undefined) => (d === null || d === undefined ? null : Number(d.toString()));
