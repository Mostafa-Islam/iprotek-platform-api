/**
 * File: src/privileges/classes/class-rules.spec.ts
 * Purpose: Class dates, cut-off, seats and the waitlist order.
 */
import { bookProblem, leaveProblem, promoted, seatFor, sessionWindows, type Schedule, type SessionRule } from "./class-rules.js";

const weekly: Schedule = { repeat: "WEEKLY", weekdays: [0, 2], startsOn: "2026-12-17", endsOn: "2026-12-31", startTime: "18:00", durationMinutes: 60 };

describe("sessionWindows", () => {
    it("makes one date per chosen weekday until the end date, in the company time zone", () => {
        const days = sessionWindows(weekly, "Asia/Qatar");
        expect(days.map((d) => d.day)).toEqual(["2026-12-20", "2026-12-22", "2026-12-27", "2026-12-29"]);
        expect(days[0].startsAt.toISOString()).toBe("2026-12-20T15:00:00.000Z");
        expect(days[0].endsAt.toISOString()).toBe("2026-12-20T16:00:00.000Z");
    });

    it("makes one date for a one-off class, whatever the weekday list says", () => {
        expect(sessionWindows({ ...weekly, repeat: "ONCE", weekdays: [] }, "Asia/Qatar").map((d) => d.day)).toEqual(["2026-12-17"]);
    });
});

describe("cut-off", () => {
    const now = new Date("2026-12-17T10:00:00Z");
    const s = (over: Partial<SessionRule> = {}): SessionRule => ({ startsAt: new Date("2026-12-17T15:00:00Z"), cancelledAt: null, cutoffHours: 2, classStatus: "ACTIVE", ...over });

    it("stops bookings late, after the start, on a cancelled date or a closed class", () => {
        expect(bookProblem(s(), now)).toBeNull();
        expect(bookProblem(s({ cutoffHours: 6 }), now)).toContain("6 hour");
        expect(bookProblem(s({ startsAt: now }), now)).toContain("started");
        expect(bookProblem(s({ cancelledAt: now }), now)).toContain("cancelled");
        expect(bookProblem(s({ classStatus: "INACTIVE" }), now)).toContain("no bookings");
    });

    it("keeps a seat after the cut-off, but lets people leave the waitlist", () => {
        expect(leaveProblem(s(), "BOOKED", now)).toBeNull();
        expect(leaveProblem(s({ cutoffHours: 6 }), "BOOKED", now)).toContain("call the office");
        expect(leaveProblem(s({ cutoffHours: 6 }), "WAITLISTED", now)).toBeNull();
        expect(leaveProblem(s(), "CANCELLED", now)).toContain("already cancelled");
    });
});

describe("seats and waitlist", () => {
    const at = (m: number) => new Date(Date.UTC(2026, 11, 17, 10, m));

    it("fills the seats, then the waitlist", () => {
        expect(seatFor(2, 1)).toBe("BOOKED");
        expect(seatFor(2, 2)).toBe("WAITLISTED");
        expect(seatFor(2, 3)).toBe("WAITLISTED"); // capacity was lowered
    });

    it("promotes first come first served, only into free seats", () => {
        const waiting = [{ id: "c", queuedAt: at(3) }, { id: "a", queuedAt: at(1) }, { id: "b", queuedAt: at(1) }];
        expect(promoted(5, 4, waiting)).toEqual(["a"]);
        expect(promoted(5, 3, waiting)).toEqual(["a", "b"]);
        expect(promoted(5, 5, waiting)).toEqual([]);
        expect(promoted(5, 6, waiting)).toEqual([]);
    });
});
