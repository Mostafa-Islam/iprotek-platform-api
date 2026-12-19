/**
 * File: src/privileges/classes/class-rules.ts
 * Purpose: THE rules of classes (Step 44), pure and unit-tested (class-rules.spec.ts):
 *          - sessionWindows(): the dates of a class (once, or weekly on chosen days until the end date), company time zone
 *          - bookProblem() / leaveProblem(): the resident's cut-off · seatFor(): a seat or the waitlist · promoted(): who moves up
 *          The service locks the session row first, then asks these again.
 */
import { minutesOf, weekdayOf } from "../../common/slots/slot-rules.js";
import { addDays, zonedMidnight } from "../../common/time-zone.js";

export const MAX_SESSIONS = 200;

export type Schedule = { repeat: "ONCE" | "WEEKLY"; weekdays: number[]; startsOn: string; endsOn: string; startTime: string; durationMinutes: number };
export type SessionWindow = { day: string; startsAt: Date; endsAt: Date };

export function sessionWindows(s: Schedule, timeZone: string): SessionWindow[] {
    const start = minutesOf(s.startTime)!;
    const out: SessionWindow[] = [];
    const last = s.repeat === "ONCE" ? s.startsOn : s.endsOn;
    for (let day = s.startsOn; day <= last && out.length <= MAX_SESSIONS; day = addDays(day, 1)) {
        if (s.repeat === "WEEKLY" && !s.weekdays.includes(weekdayOf(day))) continue;
        const startsAt = new Date(zonedMidnight(day, timeZone).getTime() + start * 60_000);
        out.push({ day, startsAt, endsAt: new Date(startsAt.getTime() + s.durationMinutes * 60_000) });
    }
    return out;
}

export type SessionRule = { startsAt: Date; cancelledAt: Date | null; cutoffHours: number; classStatus: string };

// null = the resident may take a seat (or wait) now
export function bookProblem(s: SessionRule, now: Date): string | null {
    if (s.cancelledAt) return "This date was cancelled";
    if (s.classStatus !== "ACTIVE") return "This class takes no bookings now";
    if (s.startsAt <= now) return "This class has already started";
    if (s.startsAt.getTime() - now.getTime() < s.cutoffHours * 3_600_000) return `Book at least ${s.cutoffHours} hour(s) before the start`;
    return null;
}

// Leaving the waitlist is always fine; a seat only before the cut-off
export function leaveProblem(s: SessionRule, status: "BOOKED" | "WAITLISTED" | "CANCELLED", now: Date): string | null {
    if (status === "CANCELLED") return "This booking is already cancelled";
    if (s.startsAt <= now) return "This class has already started";
    if (status === "BOOKED" && s.startsAt.getTime() - now.getTime() < s.cutoffHours * 3_600_000) return `Seats can be cancelled up to ${s.cutoffHours} hour(s) before the start — please call the office`;
    return null;
}

export const seatFor = (capacity: number, booked: number): "BOOKED" | "WAITLISTED" => (booked < capacity ? "BOOKED" : "WAITLISTED");

export type Waiting = { id: string; queuedAt: Date };

// The ones who get a seat now: free seats × first come first served (same moment → by id, so the order never changes)
export function promoted(capacity: number, booked: number, waiting: Waiting[]): string[] {
    const free = Math.max(0, capacity - booked);
    return [...waiting].sort((a, b) => a.queuedAt.getTime() - b.queuedAt.getTime() || a.id.localeCompare(b.id)).slice(0, free).map((w) => w.id);
}
