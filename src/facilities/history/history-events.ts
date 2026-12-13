/**
 * File: src/facilities/history/history-events.ts
 * Purpose: Facility bookings → the core history's ONE event shape (pure, unit-tested in history-events.spec.ts).
 *          One event per booking, at its start; status = the booking status (the front end labels it); on a building
 *          history the place is the facility's level / common area. Own copy of the place label (modules never import
 *          each other — the Maintenance module has the same small helper).
 */
import type { HistoryEvent, HistoryPlace } from "../../history/history.types.js";

export type BookingHistoryRow = {
    id: string;
    code: string;
    status: string; // FacilityBookingStatus
    startsAt: Date;
    endsAt: Date;
    residentName: string;
    pax: number;
    unit: { number: string }; // the booking unit (the resident's)
    facility: { id: string; name: string; unitId: string | null; level: { code: string } | null; unit: { number: string } | null };
};

// "18:00–20:00" of a booking in the company time zone
function clockRange(r: Pick<BookingHistoryRow, "startsAt" | "endsAt">, tz: string): string {
    const clock = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
    const end = clock(r.endsAt);
    return `${clock(r.startsAt)}–${end === "00:00" ? "24:00" : end}`;
}

export function bookingEvent(r: BookingHistoryRow, view: Pick<HistoryPlace, "kind">, tz: string): HistoryEvent {
    const label = [r.facility.level?.code, r.facility.unit?.number].filter(Boolean).join(" / ");
    return {
        id: `facilities:${r.id}:booking`,
        type: "booking",
        kind: "booked",
        at: r.startsAt.toISOString(),
        title: `${r.facility.name} ${clockRange(r, tz)} — ${r.unit.number}${r.pax > 1 ? `, ${r.pax} people` : ""}`,
        code: r.code,
        href: `/bookings/${r.id}`,
        status: r.status,
        // Building history: where in the building (the facility's area → its unit page)
        place: view.kind === "building" && label ? { label: `${label} · ${r.facility.name}`, href: r.facility.unitId ? `/locations/units/${r.facility.unitId}` : `/facilities/${r.facility.id}` } : null,
        who: r.residentName,
    };
}
