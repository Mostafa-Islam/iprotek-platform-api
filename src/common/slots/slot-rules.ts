/**
 * File: src/common/slots/slot-rules.ts
 * Purpose: THE general rules of booking a time (CORE, pure; moved here from facilities/bookings/booking-rules.ts in Step 43 so
 *          Facility Booking and Resident Services share ONE copy without importing each other): opening hours per weekday, local
 *          window ↔ instants, slots, notice / days ahead, capacity (peakPax), closures, the availability grid, the residents'
 *          cancel cut-off. Times are in the company time zone, in steps of 15 minutes; "24:00" = midnight.
 *          Tested in facilities/bookings/booking-rules.spec.ts and services/requests/service-rules.spec.ts.
 */
import { addDays, zonedMidnight } from "../time-zone.js";

// ---------- Shapes ----------

export const STEP_MINUTES = 15;
export const DAY_MINUTES = 24 * 60;

// One weekday's opening window ("06:00"–"22:00"; close may be "24:00"); null = closed that day
export type DayHours = { open: string; close: string } | null;

// 7 entries, index 0 = Sunday … 6 = Saturday (same order as Date.getUTCDay())
export type OpeningHours = DayHours[];

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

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

// Resident types in messages
export const TYPE_TEXT: Record<string, string> = { owner: "unit owners", member: "unit members", master_tenant: "master tenants", tenant_member: "tenant members" };

// 90 → "1 h 30 min", 60 → "1 hour", 30 → "30 minutes"
export function durationText(minutes: number): string {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (!h) return `${m} minutes`;
    if (!m) return h === 1 ? "1 hour" : `${h} hours`;
    return `${h} h ${m} min`;
}

// ---------- Opening hours and timing of one request ----------

// The weekday's opening window in minutes; null = closed that day
export function openWindow(openingHours: OpeningHours, date: string): { open: number; close: number; text: string } | null {
    const day = openingHours[weekdayOf(date)] ?? null;
    const open = day ? minutesOf(day.open) : null;
    const close = day ? minutesOf(day.close, true) : null;
    return day && open !== null && close !== null ? { open, close, text: `${day.open}–${day.close}` } : null;
}

export function hoursProblem(name: string, openingHours: OpeningHours, w: LocalWindow): Problem | null {
    const day = openWindow(openingHours, w.date);
    const weekday = WEEKDAY_NAMES[weekdayOf(w.date)];
    if (!day) return { rule: "hours", message: `${name} is closed on ${weekday}s` };
    return w.startMin < day.open || w.endMin > day.close ? { rule: "hours", message: `${name} is open ${day.text} on ${weekday}s` } : null;
}

// Not in the past, enough notice, not too far ahead
export function timingProblems(name: string, rules: { minNoticeHours: number; maxAdvanceDays: number }, w: LocalWindow, now: Date, todayIso: string): Problem[] {
    const out: Problem[] = [];
    if (w.startsAt.getTime() <= now.getTime()) {
        out.push({ rule: "past", message: "The booking can't start in the past" });
    } else if (w.startsAt.getTime() - now.getTime() < rules.minNoticeHours * 3_600_000) {
        out.push({ rule: "notice", message: `Book at least ${rules.minNoticeHours} hour(s) ahead` });
    }
    if (w.date > addDays(todayIso, rules.maxAdvanceDays)) out.push({ rule: "advance", message: `${name} can be booked at most ${rules.maxAdvanceDays} day(s) ahead` });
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
export type GridRules = { capacity: number; mode: "SLOTS" | "FLEXIBLE"; slotMinutes: number | null; openingHours: OpeningHours };

export function dayCells(f: GridRules, date: string, timeZone: string, taken: Taken[], closures: ClosureLike[], now: Date): Cell[] {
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

// Residents cancel only before the cut-off (the office may cancel any open one, with a reason)
export function cancelProblem(startsAt: Date, cutoffHours: number, now: Date, noun = "booking"): string | null {
    if (startsAt.getTime() <= now.getTime()) return `This ${noun} has already started — please call the office`;
    if (startsAt.getTime() - now.getTime() < cutoffHours * 3_600_000) return `${noun[0].toUpperCase()}${noun.slice(1)}s can be cancelled up to ${cutoffHours} hour(s) before the start — please call the office`;
    return null;
}

// ---------- Opening hours (form) ----------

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
