/**
 * File: src/facilities/reports/usage-math.ts
 * Purpose: THE figures of the Facility Usage report (pure, unit-tested in usage-math.spec.ts — like report-math.ts):
 *          - booked   = every booking that wasn't cancelled or rejected (REQUESTED, CONFIRMED, COMPLETED, NO_SHOW)
 *          - used     = COMPLETED + CONFIRMED bookings that are already over ("not marked" — the office didn't record
 *                       the outcome; they count as used, and are listed apart so the office can mark them)
 *          - hours    = length of the bookings (booked hours, used hours); people = places used (1 + guests)
 *          - no-show rate = NO_SHOW ÷ (used + NO_SHOW) — null when nothing happened yet ("—", never "0 %")
 *          - fees recorded = fee of the used bookings (payments come in Phase 2; information only)
 *          The service reads the rows (period, scope, filters); this file only counts.
 */

export type UsageRow = {
    facilityId: string;
    facilityName: string;
    buildingName: string;
    status: "REQUESTED" | "CONFIRMED" | "COMPLETED" | "NO_SHOW" | "CANCELLED" | "REJECTED";
    startsAt: Date;
    endsAt: Date;
    pax: number;
    fee: number | null;
    weekday: number; // local weekday of startsAt (0 = Sunday), company time zone
};

export type UsageFigures = {
    booked: number;
    used: number;
    notMarked: number; // CONFIRMED and over
    completed: number;
    noShows: number;
    noShowRate: number | null; // %
    cancelled: number;
    rejected: number;
    waiting: number; // REQUESTED
    hoursBooked: number;
    hoursUsed: number;
    people: number; // places used by the used bookings
    fees: number;
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const hoursOf = (r: UsageRow) => (r.endsAt.getTime() - r.startsAt.getTime()) / 3_600_000;

// Was it used? COMPLETED, or CONFIRMED and already over at "now"
export const isUsed = (r: Pick<UsageRow, "status" | "endsAt">, now: Date) => r.status === "COMPLETED" || (r.status === "CONFIRMED" && r.endsAt.getTime() <= now.getTime());
export const isBooked = (r: Pick<UsageRow, "status">) => r.status !== "CANCELLED" && r.status !== "REJECTED";

// The figures of a set of bookings
export function usageFigures(rows: UsageRow[], now: Date): UsageFigures {
    const booked = rows.filter(isBooked);
    const used = rows.filter((r) => isUsed(r, now));
    const noShows = rows.filter((r) => r.status === "NO_SHOW").length;
    const happened = used.length + noShows;
    return {
        booked: booked.length,
        used: used.length,
        notMarked: used.filter((r) => r.status === "CONFIRMED").length,
        completed: used.filter((r) => r.status === "COMPLETED").length,
        noShows,
        noShowRate: happened ? round1((noShows / happened) * 100) : null,
        cancelled: rows.filter((r) => r.status === "CANCELLED").length,
        rejected: rows.filter((r) => r.status === "REJECTED").length,
        waiting: rows.filter((r) => r.status === "REQUESTED").length,
        hoursBooked: round1(booked.reduce((s, r) => s + hoursOf(r), 0)),
        hoursUsed: round1(used.reduce((s, r) => s + hoursOf(r), 0)),
        people: used.reduce((s, r) => s + r.pax, 0),
        fees: Math.round(used.reduce((s, r) => s + (r.fee ?? 0), 0) * 100) / 100,
    };
}

// One line per facility (most booked first), with the same figures
export function perFacility(rows: UsageRow[], now: Date): (UsageFigures & { facilityId: string; facility: string; building: string })[] {
    const groups = new Map<string, UsageRow[]>();
    for (const r of rows) groups.set(r.facilityId, [...(groups.get(r.facilityId) ?? []), r]);
    return [...groups.values()]
        .map((list) => ({ facilityId: list[0].facilityId, facility: list[0].facilityName, building: list[0].buildingName, ...usageFigures(list, now) }))
        .sort((a, b) => b.booked - a.booked || a.facility.localeCompare(b.facility));
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// Booked bookings per weekday, Sunday → Saturday (all 7 days, zeros included — the busy days stand out)
export function byWeekday(rows: UsageRow[]): { label: string; value: number }[] {
    const counts = [0, 0, 0, 0, 0, 0, 0];
    for (const r of rows.filter(isBooked)) counts[r.weekday] += 1;
    return counts.map((value, i) => ({ label: WEEKDAYS[i], value }));
}

// label → count, most first (bars)
export function countBy<T>(items: T[], labelOf: (item: T) => string): { label: string; value: number }[] {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(labelOf(item), (counts.get(labelOf(item)) ?? 0) + 1);
    return [...counts.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}
