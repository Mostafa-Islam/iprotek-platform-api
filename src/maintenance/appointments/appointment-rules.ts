/**
 * File: src/maintenance/appointments/appointment-rules.ts
 * Purpose: THE appointment rules (pure, unit-tested in appointment-rules.spec.ts — like asset-rules.ts):
 *          - pickContact(): who the office calls — from the unit's OPEN stays of current residents (ACTIVE / PENDING):
 *            Master Tenant first, else Unit Owner, else any other current resident; ties → the oldest move-in
 *          - visitWindow(): date + "09:00"–"11:00" in the company time zone → instants; 15-minute steps, end after start,
 *            at most 12 hours, not in the past, at most a year ahead
 *          - overlaps(): two visits share time (the "same technician" clash warning)
 *          - outcomeProblem(): DONE / NO_ACCESS only from the visit's day on (company today)
 *          - windowLabel(): "14 Dec 2026, 09:00–11:00" for messages, timelines and audit summaries
 */
import { zonedMidnight } from "../../common/time-zone.js";

// ---------- Contact ----------

// One open stay in the unit (ResidentStay + the resident's status)
export type StayCandidate = {
    residentId: string | null;
    residentName: string;
    type: string; // owner, member, master_tenant, tenant_member
    movedInOn: Date;
    residentStatus: string | null; // ACTIVE / PENDING = current; null = resident deleted
};

// Who answers for the unit: tenants live there, so the Master Tenant comes first
const CONTACT_ORDER = ["master_tenant", "owner"];
const rank = (type: string) => {
    const i = CONTACT_ORDER.indexOf(type);
    return i === -1 ? CONTACT_ORDER.length : i;
};

// Best contact for a visit, or null when nobody lives there now (→ no appointment)
export function pickContact(stays: StayCandidate[]): { residentId: string; name: string } | null {
    const current = stays.filter((s) => s.residentId && (s.residentStatus === "ACTIVE" || s.residentStatus === "PENDING"));
    const best = [...current].sort((a, b) => rank(a.type) - rank(b.type) || a.movedInOn.getTime() - b.movedInOn.getTime())[0];
    return best ? { residentId: best.residentId!, name: best.residentName } : null;
}

// ---------- Time window ----------

export const STEP_MINUTES = 15;
export const MAX_WINDOW_HOURS = 12;
export const MAX_DAYS_AHEAD = 366;

export type WindowInput = { date: string; start: string; end: string }; // "2026-12-14", "09:00", "11:00"
export type VisitWindow = { startsAt: Date; endsAt: Date };

// "09:30" → 570 minutes; anything else → null
function minutesOf(hhmm: string): number | null {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// The window as instants, or the first problem (shown as the API's 400 message)
export function visitWindow(input: WindowInput, timeZone: string, now: Date): VisitWindow | { error: string } {
    const start = minutesOf(input.start);
    const end = minutesOf(input.end);
    if (start === null || end === null) return { error: "Use the time format HH:MM" };
    if (start % STEP_MINUTES || end % STEP_MINUTES) return { error: `Times go in steps of ${STEP_MINUTES} minutes` };
    if (end <= start) return { error: "The end time must be after the start time" };
    if (end - start > MAX_WINDOW_HOURS * 60) return { error: `A visit window can be at most ${MAX_WINDOW_HOURS} hours` };

    // Midnight of the day in the company time zone + the minutes (Qatar has no summer time; others are close enough)
    const midnight = zonedMidnight(input.date, timeZone);
    const startsAt = new Date(midnight.getTime() + start * 60_000);
    const endsAt = new Date(midnight.getTime() + end * 60_000);
    if (startsAt.getTime() <= now.getTime()) return { error: "The visit can't start in the past" };
    if (startsAt.getTime() > now.getTime() + MAX_DAYS_AHEAD * 86_400_000) return { error: "A visit can be booked at most a year ahead" };
    return { startsAt, endsAt };
}

// Two windows share time (touching ends don't count: 09:00–10:00 and 10:00–11:00 are fine)
export const overlaps = (a: VisitWindow, b: VisitWindow) => a.startsAt < b.endsAt && b.startsAt < a.endsAt;

// ---------- Outcome ----------

// Plain date of an instant in the time zone ("2026-12-14")
export function localDay(instant: Date, timeZone: string): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

// DONE / NO_ACCESS can't be recorded before the visit's day (todayIso = company today)
export function outcomeProblem(startsAt: Date | null, timeZone: string, todayIso: string): string | null {
    if (!startsAt) return "Book a time first";
    return localDay(startsAt, timeZone) > todayIso ? "A visit can be marked done or no access from its day on" : null;
}

// ---------- Labels ----------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "09:30" of an instant in the time zone
function clock(instant: Date, timeZone: string): string {
    return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(instant);
}

// "14 Dec 2026, 09:00–11:00" (formatted by hand like lib/format.ts on the front end)
export function windowLabel(w: { startsAt: Date | null; endsAt: Date | null }, timeZone: string): string {
    if (!w.startsAt || !w.endsAt) return "no time yet";
    const [y, m, d] = localDay(w.startsAt, timeZone).split("-");
    return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}, ${clock(w.startsAt, timeZone)}–${clock(w.endsAt, timeZone)}`;
}

// Window → the form's fields again (date + times in the time zone), for the reschedule form defaults
export function windowParts(w: VisitWindow, timeZone: string): WindowInput {
    return { date: localDay(w.startsAt, timeZone), start: clock(w.startsAt, timeZone), end: clock(w.endsAt, timeZone) };
}
