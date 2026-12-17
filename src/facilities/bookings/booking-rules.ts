/**
 * File: src/facilities/bookings/booking-rules.ts
 * Purpose: THE facility booking rules (pure, unit-tested in booking-rules.spec.ts — like appointment-rules.ts).
 *          Every rule is a setting of the facility (editable per facility); times are in the company time zone.
 *          - bookingWindow(): date + "18:00"–"20:00" → instants (15-minute steps, end after start; "24:00" = midnight)
 *          - staticProblems(): what can be checked without other bookings — facility active, who may book (resident
 *            type), unit blocked, opening hours of that weekday, slot alignment (SLOTS) / shortest booking (FLEXIBLE),
 *            longest booking, not in the past, minimum notice, maximum days in advance, guests
 *          - limitProblems(): bookings of the unit for this facility per day / per week (week start = General setting)
 *          - capacityProblem(): exclusive (capacity 1) → no overlap at all; shared → the peak of places used
 *            (1 + guests per booking) during the window plus this booking ≤ capacity
 *          - closureProblem(): a closure overlapping the window
 *          - dayCells(): the availability grid of one day (free / full / closed / past + places left)
 *          - cancelProblem(): residents cancel only before the cut-off
 *          The office may override ONLY the rules in OVERRIDABLE_RULES (notice, advance window, limits) with a reason;
 *          capacity, closures, the unit block and the opening hours are never overridden.
 *          Bookings are "open" while REQUESTED / CONFIRMED (booking-status.ts) — only those use capacity.
 */
import { zonedMidnight } from "../../common/time-zone.js";
import {
    clockOf,
    durationText,
    hoursProblem,
    minutesOf,
    openWindow,
    STEP_MINUTES,
    timingProblems,
    TYPE_TEXT,
    type LocalWindow,
    type OpeningHours,
    type Problem,
    type RuleName,
    type Window,
} from "../../common/slots/slot-rules.js";

// The general rules (hours, slots, capacity, closures, grid, cut-off) are core since Step 43 — same names as before
export * from "../../common/slots/slot-rules.js";

// ---------- Shapes ----------

// The facility's rules as the checks need them
export type FacilityRules = {
    name: string;
    status: string; // ACTIVE / INACTIVE
    capacity: number;
    maxGuests: number;
    mode: "SLOTS" | "FLEXIBLE";
    slotMinutes: number | null;
    minMinutes: number;
    maxMinutes: number;
    openingHours: OpeningHours;
    minNoticeHours: number;
    maxAdvanceDays: number;
    cancelCutoffHours: number;
    maxPerDay: number | null;
    maxPerWeek: number | null;
    allowedTypes: readonly string[];
};

// Rules the office may override with a reason (facilities.approve) — never capacity, closures, blocks or hours
export const OVERRIDABLE_RULES: readonly RuleName[] = ["notice", "advance", "limit-day", "limit-week"];

// ---------- Rules without other bookings ----------

export type StaticContext = {
    facility: FacilityRules;
    window: LocalWindow;
    guests: number;
    residentType: string;
    blockedReason: string | null; // the unit's "bookings blocked" reason (null = not blocked)
    now: Date;
    todayIso: string; // company today
};

// Every rule that doesn't need other bookings, in a fixed order (the first is the message shown)
export function staticProblems(ctx: StaticContext): Problem[] {
    const { facility: f, window: w } = ctx;
    const out: Problem[] = [];
    const name = f.name;

    if (f.status !== "ACTIVE") out.push({ rule: "inactive", message: `${name} is not taking bookings now` });
    if (!f.allowedTypes.includes(ctx.residentType)) out.push({ rule: "type", message: `${name} can't be booked by ${TYPE_TEXT[ctx.residentType] ?? "this resident type"}` });
    if (ctx.blockedReason) out.push({ rule: "blocked", message: `Bookings are blocked for this unit: ${ctx.blockedReason}` });

    // Opening hours of that weekday
    const closed = hoursProblem(name, f.openingHours, w);
    if (closed) out.push(closed);

    // Slots / length
    const length = w.endMin - w.startMin;
    if (f.mode === "SLOTS" && f.slotMinutes) {
        const from = openWindow(f.openingHours, w.date)?.open ?? 0;
        if ((w.startMin - from) % f.slotMinutes !== 0 || length % f.slotMinutes !== 0) {
            out.push({ rule: "slot", message: `Book whole ${f.slotMinutes}-minute slots starting from ${clockOf(from)}` });
        }
    } else if (length < f.minMinutes) {
        out.push({ rule: "duration", message: `A booking is at least ${durationText(f.minMinutes)}` });
    }
    if (length > f.maxMinutes) out.push({ rule: "duration", message: `A booking can be at most ${durationText(f.maxMinutes)}` });

    // When
    out.push(...timingProblems(name, f, w, ctx.now, ctx.todayIso));

    if (ctx.guests > f.maxGuests) out.push({ rule: "guests", message: f.maxGuests === 0 ? `${name} takes no guests` : `At most ${f.maxGuests} guest(s) per booking` });
    return out;
}

// ---------- Limits per unit ----------

// countDay / countWeek = the unit's open + completed bookings of this facility that day / week (this one not included)
export function limitProblems(f: Pick<FacilityRules, "maxPerDay" | "maxPerWeek">, countDay: number, countWeek: number): Problem[] {
    const out: Problem[] = [];
    if (f.maxPerDay !== null && countDay >= f.maxPerDay) out.push({ rule: "limit-day", message: `Your unit already has ${countDay} booking(s) that day (limit ${f.maxPerDay})` });
    if (f.maxPerWeek !== null && countWeek >= f.maxPerWeek) out.push({ rule: "limit-week", message: `Your unit already has ${countWeek} booking(s) that week (limit ${f.maxPerWeek})` });
    return out;
}

// ---------- Closure window (closures form) ----------

export const MAX_CLOSURE_DAYS = 366;

// Start date + time → end date + time ("24:00" = end of that day) as instants; 15-minute steps, end after start,
// not already over, at most a year long
export function closureWindow(
    input: { startDate: string; startTime: string; endDate: string; endTime: string },
    timeZone: string,
    now: Date,
): Window | { error: string } {
    const s = minutesOf(input.startTime);
    const e = minutesOf(input.endTime, true);
    if (s === null || e === null) return { error: "Use the time format HH:MM" };
    if (s % STEP_MINUTES || e % STEP_MINUTES) return { error: `Times go in steps of ${STEP_MINUTES} minutes` };
    const startsAt = new Date(zonedMidnight(input.startDate, timeZone).getTime() + s * 60_000);
    const endsAt = new Date(zonedMidnight(input.endDate, timeZone).getTime() + e * 60_000);
    if (endsAt <= startsAt) return { error: "The closure must end after it starts" };
    if (endsAt <= now) return { error: "This closure has already ended" };
    if (endsAt.getTime() - startsAt.getTime() > MAX_CLOSURE_DAYS * 86_400_000) return { error: "A closure can be at most a year long" };
    return { startsAt, endsAt };
}
