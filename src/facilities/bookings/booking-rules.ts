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
import { addDays, zonedMidnight } from "../../common/time-zone.js";

// ---------- Shapes ----------

export const STEP_MINUTES = 15;
export const DAY_MINUTES = 24 * 60;

// One weekday's opening window ("06:00"–"22:00"; close may be "24:00"); null = closed that day
export type DayHours = { open: string; close: string } | null;

// 7 entries, index 0 = Sunday … 6 = Saturday (same order as Date.getUTCDay())
export type OpeningHours = DayHours[];

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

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

export type Window = { startsAt: Date; endsAt: Date };

// The requested time as minutes of the local day (the rules on hours / slots use these)
export type LocalWindow = Window & { date: string; startMin: number; endMin: number };

// A broken rule: which one (the office may override some) and the message (the API's 400 / 409 text)
export type RuleName =
    | "inactive"
    | "type"
    | "blocked"
    | "hours"
    | "slot"
    | "duration"
    | "past"
    | "notice"
    | "advance"
    | "guests"
    | "limit-day"
    | "limit-week"
    | "capacity"
    | "closure";
export type Problem = { rule: RuleName; message: string };

// Rules the office may override with a reason (facilities.approve) — never capacity, closures, blocks or hours
export const OVERRIDABLE_RULES: readonly RuleName[] = ["notice", "advance", "limit-day", "limit-week"];

// ---------- Time helpers ----------

// "09:30" → 570; "24:00" → 1440 (only as an end); anything else → null
export function minutesOf(hhmm: string, allowEnd = false): number | null {
    if (allowEnd && hhmm === "24:00") return DAY_MINUTES;
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// 570 → "09:30"; 1440 → "24:00"
export const clockOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

// Weekday of a plain date (0 = Sunday)
export const weekdayOf = (date: string) => new Date(`${date}T00:00:00.000Z`).getUTCDay();

// Plain date of an instant in the time zone ("2026-12-14")
export function localDay(instant: Date, timeZone: string): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

// "18:30" of an instant in the time zone
export function localClock(instant: Date, timeZone: string): string {
    return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(instant);
}

// First and last day (inclusive) of the week holding "date" (weekStart 0 = Sunday, 1 = Monday, 6 = Saturday)
export function weekRange(date: string, weekStart: number): { first: string; last: string } {
    const back = (weekdayOf(date) - weekStart + 7) % 7;
    const first = addDays(date, -back);
    return { first, last: addDays(first, 6) };
}

// General setting weekStart ("Sunday" / "Monday" / "Saturday") → weekday number
export const weekStartIndex = (name: string) => Math.max(0, WEEKDAY_NAMES.indexOf(name as (typeof WEEKDAY_NAMES)[number]));

// Two windows share time (touching ends don't: 09:00–10:00 and 10:00–11:00 are fine)
export const overlaps = (a: Window, b: Window) => a.startsAt < b.endsAt && b.startsAt < a.endsAt;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "14 Dec 2026, 18:00–20:00" (messages, timelines, audit summaries)
export function windowLabel(w: Window, timeZone: string): string {
    const [y, m, d] = localDay(w.startsAt, timeZone).split("-");
    const sameDay = localDay(w.startsAt, timeZone) === localDay(new Date(w.endsAt.getTime() - 1), timeZone);
    const end = sameDay ? localClock(w.endsAt, timeZone).replace(/^00:00$/, "24:00") : `${localDay(w.endsAt, timeZone)} ${localClock(w.endsAt, timeZone)}`;
    return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}, ${localClock(w.startsAt, timeZone)}–${end}`;
}

// ---------- The requested window ----------

// Date + start / end in the company time zone → instants, or the first format problem (400)
export function bookingWindow(input: { date: string; start: string; end: string }, timeZone: string): LocalWindow | { error: string } {
    const startMin = minutesOf(input.start);
    const endMin = minutesOf(input.end, true);
    if (startMin === null || endMin === null) return { error: "Use the time format HH:MM" };
    if (startMin % STEP_MINUTES || endMin % STEP_MINUTES) return { error: `Times go in steps of ${STEP_MINUTES} minutes` };
    if (endMin <= startMin) return { error: "The end time must be after the start time" };
    const midnight = zonedMidnight(input.date, timeZone);
    return {
        date: input.date,
        startMin,
        endMin,
        startsAt: new Date(midnight.getTime() + startMin * 60_000),
        endsAt: new Date(midnight.getTime() + endMin * 60_000),
    };
}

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
    const day = f.openingHours[weekdayOf(w.date)] ?? null;
    const open = day ? minutesOf(day.open) : null;
    const close = day ? minutesOf(day.close, true) : null;
    if (!day || open === null || close === null) {
        out.push({ rule: "hours", message: `${name} is closed on ${WEEKDAY_NAMES[weekdayOf(w.date)]}s` });
    } else if (w.startMin < open || w.endMin > close) {
        out.push({ rule: "hours", message: `${name} is open ${day.open}–${day.close} on ${WEEKDAY_NAMES[weekdayOf(w.date)]}s` });
    }

    // Slots / length
    const length = w.endMin - w.startMin;
    if (f.mode === "SLOTS" && f.slotMinutes) {
        const from = open ?? 0;
        if ((w.startMin - from) % f.slotMinutes !== 0 || length % f.slotMinutes !== 0) {
            out.push({ rule: "slot", message: `Book whole ${f.slotMinutes}-minute slots starting from ${clockOf(from)}` });
        }
    } else if (length < f.minMinutes) {
        out.push({ rule: "duration", message: `A booking is at least ${durationText(f.minMinutes)}` });
    }
    if (length > f.maxMinutes) out.push({ rule: "duration", message: `A booking can be at most ${durationText(f.maxMinutes)}` });

    // When
    if (w.startsAt.getTime() <= ctx.now.getTime()) {
        out.push({ rule: "past", message: "The booking can't start in the past" });
    } else if (w.startsAt.getTime() - ctx.now.getTime() < f.minNoticeHours * 3_600_000) {
        out.push({ rule: "notice", message: `Book at least ${f.minNoticeHours} hour(s) ahead` });
    }
    if (w.date > addDays(ctx.todayIso, f.maxAdvanceDays)) out.push({ rule: "advance", message: `${name} can be booked at most ${f.maxAdvanceDays} day(s) ahead` });

    if (ctx.guests > f.maxGuests) out.push({ rule: "guests", message: f.maxGuests === 0 ? `${name} takes no guests` : `At most ${f.maxGuests} guest(s) per booking` });
    return out;
}

const TYPE_TEXT: Record<string, string> = { owner: "unit owners", member: "unit members", master_tenant: "master tenants", tenant_member: "tenant members" };

// 90 → "1 h 30 min", 60 → "1 hour", 30 → "30 minutes"
export function durationText(minutes: number): string {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (!h) return `${m} minutes`;
    if (!m) return h === 1 ? "1 hour" : `${h} hours`;
    return `${h} h ${m} min`;
}

// ---------- Limits per unit ----------

// countDay / countWeek = the unit's open + completed bookings of this facility that day / week (this one not included)
export function limitProblems(f: Pick<FacilityRules, "maxPerDay" | "maxPerWeek">, countDay: number, countWeek: number): Problem[] {
    const out: Problem[] = [];
    if (f.maxPerDay !== null && countDay >= f.maxPerDay) out.push({ rule: "limit-day", message: `Your unit already has ${countDay} booking(s) that day (limit ${f.maxPerDay})` });
    if (f.maxPerWeek !== null && countWeek >= f.maxPerWeek) out.push({ rule: "limit-week", message: `Your unit already has ${countWeek} booking(s) that week (limit ${f.maxPerWeek})` });
    return out;
}

// ---------- Capacity ----------

export type Taken = Window & { pax: number };

// Highest number of places used at the same moment inside the window by the given bookings
export function peakPax(window: Window, taken: Taken[]): number {
    const inside = taken.filter((t) => overlaps(window, t));
    // Sweep over start / end points: ends before starts at the same instant (touching bookings don't add up)
    const points = inside.flatMap((t) => [
        { at: Math.max(t.startsAt.getTime(), window.startsAt.getTime()), d: t.pax },
        { at: Math.min(t.endsAt.getTime(), window.endsAt.getTime()), d: -t.pax },
    ]);
    points.sort((a, b) => a.at - b.at || a.d - b.d);
    let now = 0;
    let peak = 0;
    for (const p of points) {
        now += p.d;
        peak = Math.max(peak, now);
    }
    return peak;
}

// Exclusive: any open booking in the window → taken. Shared: peak + pax must fit. (409 in the service)
export function capacityProblem(capacity: number, pax: number, window: Window, taken: Taken[]): Problem | null {
    if (capacity <= 1) {
        return taken.some((t) => overlaps(window, t)) ? { rule: "capacity", message: "This time is already booked — choose another time" } : null;
    }
    const left = capacity - peakPax(window, taken);
    if (pax > left) {
        return { rule: "capacity", message: left <= 0 ? "This time is fully booked — choose another time" : `Only ${left} place(s) left at this time (you asked for ${pax})` };
    }
    return null;
}

// ---------- Closures ----------

export type ClosureLike = Window & { reason: string };

// The first closure overlapping the window → 400 with its reason
export function closureProblem(window: Window, closures: ClosureLike[], timeZone: string): Problem | null {
    const c = closures.find((x) => overlaps(window, x));
    return c ? { rule: "closure", message: `Closed ${windowLabel(c, timeZone)}: ${c.reason}` } : null;
}

// ---------- Availability grid ----------

export type CellState = "free" | "full" | "closed" | "past";
export type Cell = { start: string; end: string; state: CellState; left: number };

// Cell length of the grid: the slot length (SLOTS) or 30 minutes (FLEXIBLE)
export const FLEXIBLE_CELL_MINUTES = 30;

// The cells of one day: opening hours cut in slots; each cell free / full (no place left) / closed (a closure) /
// past (already started). Who booked is never part of a cell (residents see this too).
export function dayCells(f: FacilityRules, date: string, timeZone: string, taken: Taken[], closures: ClosureLike[], now: Date): Cell[] {
    const day = f.openingHours[weekdayOf(date)] ?? null;
    const open = day ? minutesOf(day.open) : null;
    const close = day ? minutesOf(day.close, true) : null;
    if (open === null || close === null || close <= open) return [];
    const step = f.mode === "SLOTS" && f.slotMinutes ? f.slotMinutes : FLEXIBLE_CELL_MINUTES;
    const midnight = zonedMidnight(date, timeZone).getTime();

    const cells: Cell[] = [];
    for (let s = open; s + step <= close; s += step) {
        const w = { startsAt: new Date(midnight + s * 60_000), endsAt: new Date(midnight + (s + step) * 60_000) };
        const left = Math.max(0, f.capacity - peakPax(w, taken));
        const state: CellState = w.startsAt.getTime() <= now.getTime() ? "past" : closures.some((c) => overlaps(w, c)) ? "closed" : left === 0 ? "full" : "free";
        cells.push({ start: clockOf(s), end: clockOf(s + step), state, left: state === "closed" ? 0 : left });
    }
    return cells;
}

// ---------- Cancel ----------

// Residents cancel only before the cut-off (the office may cancel any open booking, with a reason)
export function cancelProblem(startsAt: Date, cutoffHours: number, now: Date): string | null {
    if (startsAt.getTime() <= now.getTime()) return "This booking has already started — please call the office";
    if (startsAt.getTime() - now.getTime() < cutoffHours * 3_600_000) return `Bookings can be cancelled up to ${cutoffHours} hour(s) before the start — please call the office`;
    return null;
}

// ---------- Opening hours (facility form) ----------

// A day's window is valid: HH:MM in 15-minute steps, close after open ("24:00" allowed as close)
export function dayHoursProblem(day: DayHours): string | null {
    if (!day) return null;
    const open = minutesOf(day.open);
    const close = minutesOf(day.close, true);
    if (open === null || close === null) return "Use the time format HH:MM";
    if (open % STEP_MINUTES || close % STEP_MINUTES) return `Times go in steps of ${STEP_MINUTES} minutes`;
    if (close <= open) return "Closing time must be after opening time";
    return null;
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
