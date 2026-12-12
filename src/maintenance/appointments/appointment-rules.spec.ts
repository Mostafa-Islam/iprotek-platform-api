/**
 * File: src/maintenance/appointments/appointment-rules.spec.ts
 * Purpose: Checks THE appointment rules: the contact picked from the unit's stays, the visit window (steps, order,
 *          length, past, a year ahead, company time zone), overlaps, the outcome day and the labels.
 *          Run: npm test
 */
import { localDay, outcomeProblem, overlaps, pickContact, visitWindow, windowLabel, windowParts, type StayCandidate } from "./appointment-rules.js";

const TZ = "Asia/Qatar"; // UTC+3, no summer time
const stay = (over: Partial<StayCandidate>): StayCandidate => ({
    residentId: "r1",
    residentName: "Resident",
    type: "owner",
    movedInOn: new Date("2025-01-01"),
    residentStatus: "ACTIVE",
    ...over,
});

describe("pickContact", () => {
    it("prefers the Master Tenant over the Unit Owner", () => {
        const picked = pickContact([stay({ residentId: "o", residentName: "Owner", type: "owner" }), stay({ residentId: "t", residentName: "Tenant", type: "master_tenant" })]);
        expect(picked).toEqual({ residentId: "t", name: "Tenant" });
    });

    it("falls back to the owner, then to any other current resident (oldest move-in first)", () => {
        expect(pickContact([stay({ residentId: "m", type: "member" }), stay({ residentId: "o", type: "owner" })])?.residentId).toBe("o");
        const members = [stay({ residentId: "late", type: "member", movedInOn: new Date("2026-05-01") }), stay({ residentId: "early", type: "member", movedInOn: new Date("2024-05-01") })];
        expect(pickContact(members)?.residentId).toBe("early");
    });

    it("ignores moved-out (INACTIVE) and deleted residents; PENDING counts as current", () => {
        expect(pickContact([stay({ type: "master_tenant", residentStatus: "INACTIVE" }), stay({ residentId: null, residentStatus: null })])).toBeNull();
        expect(pickContact([stay({ residentId: "p", residentStatus: "PENDING" })])?.residentId).toBe("p");
    });

    it("returns null for an empty unit", () => {
        expect(pickContact([])).toBeNull();
    });
});

describe("visitWindow", () => {
    const now = new Date("2026-12-12T06:00:00Z"); // 09:00 in Doha

    it("turns a Doha date + times into UTC instants", () => {
        const w = visitWindow({ date: "2026-12-14", start: "09:00", end: "11:00" }, TZ, now);
        expect(w).toEqual({ startsAt: new Date("2026-12-14T06:00:00Z"), endsAt: new Date("2026-12-14T08:00:00Z") });
    });

    it("refuses bad formats, odd minutes, reversed and too long windows", () => {
        expect(visitWindow({ date: "2026-12-14", start: "9:00", end: "11:00" }, TZ, now)).toEqual({ error: "Use the time format HH:MM" });
        expect(visitWindow({ date: "2026-12-14", start: "09:10", end: "11:00" }, TZ, now)).toEqual({ error: "Times go in steps of 15 minutes" });
        expect(visitWindow({ date: "2026-12-14", start: "11:00", end: "11:00" }, TZ, now)).toEqual({ error: "The end time must be after the start time" });
        expect(visitWindow({ date: "2026-12-14", start: "06:00", end: "18:15" }, TZ, now)).toEqual({ error: "A visit window can be at most 12 hours" });
    });

    it("refuses the past (also earlier today) and more than a year ahead", () => {
        expect(visitWindow({ date: "2026-12-12", start: "08:00", end: "10:00" }, TZ, now)).toEqual({ error: "The visit can't start in the past" });
        expect(visitWindow({ date: "2026-12-12", start: "09:00", end: "10:00" }, TZ, now)).toEqual({ error: "The visit can't start in the past" });
        expect(visitWindow({ date: "2026-12-12", start: "09:15", end: "10:00" }, TZ, now)).not.toHaveProperty("error");
        expect(visitWindow({ date: "2028-01-01", start: "09:00", end: "10:00" }, TZ, now)).toEqual({ error: "A visit can be booked at most a year ahead" });
    });
});

describe("overlaps", () => {
    const w = (s: string, e: string) => ({ startsAt: new Date(`2026-12-14T${s}:00Z`), endsAt: new Date(`2026-12-14T${e}:00Z`) });
    it("finds shared time, not touching ends", () => {
        expect(overlaps(w("06:00", "08:00"), w("07:30", "09:00"))).toBe(true);
        expect(overlaps(w("06:00", "08:00"), w("06:30", "07:00"))).toBe(true);
        expect(overlaps(w("06:00", "07:00"), w("07:00", "08:00"))).toBe(false);
    });
});

describe("outcome day and labels", () => {
    const startsAt = new Date("2026-12-14T21:30:00Z"); // 15 Dec 00:30 in Doha

    it("uses the visit's day in the company time zone", () => {
        expect(localDay(startsAt, TZ)).toBe("2026-12-15");
        expect(outcomeProblem(startsAt, TZ, "2026-12-14")).toBe("A visit can be marked done or no access from its day on");
        expect(outcomeProblem(startsAt, TZ, "2026-12-15")).toBeNull();
        expect(outcomeProblem(null, TZ, "2026-12-15")).toBe("Book a time first");
    });

    it("labels a window by hand and gives the form parts back", () => {
        const w = { startsAt: new Date("2026-12-14T06:00:00Z"), endsAt: new Date("2026-12-14T08:30:00Z") };
        expect(windowLabel(w, TZ)).toBe("14 Dec 2026, 09:00–11:30");
        expect(windowLabel({ startsAt: null, endsAt: null }, TZ)).toBe("no time yet");
        expect(windowParts(w, TZ)).toEqual({ date: "2026-12-14", start: "09:00", end: "11:30" });
    });
});
