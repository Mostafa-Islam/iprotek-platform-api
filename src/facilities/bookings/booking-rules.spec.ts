/**
 * File: src/facilities/bookings/booking-rules.spec.ts
 * Purpose: Checks THE facility booking rules (Step 37): the requested window, opening hours, slot alignment, length,
 *          past / notice / advance window, guests, who may book, the unit block, per-unit limits and week ranges,
 *          capacity (exclusive and shared places), closures, the availability grid, the cancel cut-off, closure windows
 *          and which rules the office may override.
 *          Run: npm test
 */
import {
    bookingWindow,
    cancelProblem,
    capacityProblem,
    closureProblem,
    closureWindow,
    dayCells,
    dayHoursProblem,
    durationText,
    limitProblems,
    OVERRIDABLE_RULES,
    peakPax,
    staticProblems,
    weekRange,
    weekStartIndex,
    windowLabel,
    type FacilityRules,
    type LocalWindow,
    type StaticContext,
} from "./booking-rules.js";

const TZ = "Asia/Qatar"; // UTC+3, no summer time
const at = (iso: string) => new Date(iso); // UTC instants
// Sunday 13 Dec 2026, 09:00 in Doha
const NOW = at("2026-12-13T06:00:00Z");
const TODAY = "2026-12-13";

const DAY = { open: "06:00", close: "22:00" };
const gym = (over: Partial<FacilityRules> = {}): FacilityRules => ({
    name: "Gym",
    status: "ACTIVE",
    capacity: 10,
    maxGuests: 2,
    mode: "SLOTS",
    slotMinutes: 60,
    minMinutes: 60,
    maxMinutes: 120,
    openingHours: [DAY, DAY, DAY, DAY, DAY, { open: "14:00", close: "22:00" }, DAY], // Friday afternoons only
    minNoticeHours: 2,
    maxAdvanceDays: 14,
    cancelCutoffHours: 24,
    maxPerDay: 1,
    maxPerWeek: 3,
    allowedTypes: ["owner", "master_tenant"],
    ...over,
});

// A valid window from the form fields (fails the test if the format is wrong)
function win(date: string, start: string, end: string): LocalWindow {
    const w = bookingWindow({ date, start, end }, TZ);
    if ("error" in w) throw new Error(w.error);
    return w;
}

const ctx = (over: Partial<StaticContext> = {}): StaticContext => ({
    facility: gym(),
    window: win("2026-12-14", "18:00", "19:00"), // Monday evening
    guests: 0,
    residentType: "owner",
    blockedReason: null,
    now: NOW,
    todayIso: TODAY,
    ...over,
});
const rules = (c: StaticContext) => staticProblems(c).map((p) => p.rule);

describe("bookingWindow", () => {
    it("turns the local date and times into instants (company time zone)", () => {
        const w = win("2026-12-14", "18:00", "19:30");
        expect(w.startsAt.toISOString()).toBe("2026-12-14T15:00:00.000Z");
        expect(w.endsAt.toISOString()).toBe("2026-12-14T16:30:00.000Z");
        expect([w.startMin, w.endMin]).toEqual([1080, 1170]);
    });

    it("accepts 24:00 as an end (midnight)", () => {
        expect(win("2026-12-14", "23:00", "24:00").endsAt.toISOString()).toBe("2026-12-14T21:00:00.000Z");
    });

    it("refuses a bad format, other steps than 15 minutes and an end before the start", () => {
        expect(bookingWindow({ date: "2026-12-14", start: "6pm", end: "19:00" }, TZ)).toEqual({ error: "Use the time format HH:MM" });
        expect(bookingWindow({ date: "2026-12-14", start: "18:10", end: "19:00" }, TZ)).toEqual({ error: "Times go in steps of 15 minutes" });
        expect(bookingWindow({ date: "2026-12-14", start: "19:00", end: "19:00" }, TZ)).toEqual({ error: "The end time must be after the start time" });
        expect(bookingWindow({ date: "2026-12-14", start: "24:00", end: "24:00" }, TZ)).toEqual({ error: "Use the time format HH:MM" }); // 24:00 only as an end
    });
});

describe("staticProblems", () => {
    it("passes a booking that follows every rule", () => {
        expect(staticProblems(ctx())).toEqual([]);
    });

    it("checks the opening hours of that weekday", () => {
        const closedSaturday = gym({ openingHours: [DAY, DAY, DAY, DAY, DAY, DAY, null] });
        expect(staticProblems(ctx({ facility: closedSaturday, window: win("2026-12-19", "10:00", "11:00") }))[0]).toEqual({ rule: "hours", message: "Gym is closed on Saturdays" });
        expect(staticProblems(ctx({ window: win("2026-12-18", "10:00", "11:00") }))[0]).toEqual({ rule: "hours", message: "Gym is open 14:00–22:00 on Fridays" });
        expect(rules(ctx({ window: win("2026-12-14", "21:00", "23:00") }))).toContain("hours");
    });

    it("needs whole slots counted from the opening time (SLOTS) and respects the longest booking", () => {
        expect(staticProblems(ctx({ window: win("2026-12-14", "18:30", "19:30") }))[0]).toEqual({ rule: "slot", message: "Book whole 60-minute slots starting from 06:00" });
        expect(rules(ctx({ window: win("2026-12-14", "18:00", "18:45") }))).toContain("slot");
        expect(rules(ctx({ window: win("2026-12-14", "18:00", "20:00") }))).toEqual([]); // two slots = the longest
        expect(staticProblems(ctx({ window: win("2026-12-14", "17:00", "20:00") }))).toEqual([{ rule: "duration", message: "A booking can be at most 2 hours" }]);
    });

    it("needs the shortest length in FLEXIBLE mode (15-minute steps anywhere in the hours)", () => {
        const pool = gym({ mode: "FLEXIBLE", slotMinutes: null, minMinutes: 45, maxMinutes: 180 });
        expect(rules(ctx({ facility: pool, window: win("2026-12-14", "18:15", "19:15") }))).toEqual([]);
        expect(staticProblems(ctx({ facility: pool, window: win("2026-12-14", "18:15", "18:45") }))).toEqual([{ rule: "duration", message: "A booking is at least 45 minutes" }]);
    });

    it("refuses the past, too little notice and too far ahead", () => {
        expect(rules(ctx({ window: win(TODAY, "08:00", "09:00") }))).toContain("past");
        expect(staticProblems(ctx({ window: win(TODAY, "10:00", "11:00") }))).toEqual([{ rule: "notice", message: "Book at least 2 hour(s) ahead" }]);
        expect(rules(ctx({ window: win(TODAY, "11:00", "12:00") }))).toEqual([]); // exactly 2 hours ahead
        expect(rules(ctx({ window: win("2026-12-27", "18:00", "19:00") }))).toEqual([]); // today + 14
        expect(staticProblems(ctx({ window: win("2026-12-28", "18:00", "19:00") }))).toEqual([{ rule: "advance", message: "Gym can be booked at most 14 day(s) ahead" }]);
    });

    it("checks guests, who may book, the unit block and the facility status", () => {
        expect(staticProblems(ctx({ guests: 3 }))).toEqual([{ rule: "guests", message: "At most 2 guest(s) per booking" }]);
        expect(staticProblems(ctx({ guests: 1, facility: gym({ maxGuests: 0 }) }))).toEqual([{ rule: "guests", message: "Gym takes no guests" }]);
        expect(staticProblems(ctx({ residentType: "tenant_member" }))).toEqual([{ rule: "type", message: "Gym can't be booked by tenant members" }]);
        expect(staticProblems(ctx({ blockedReason: "Service charges unpaid" }))).toEqual([{ rule: "blocked", message: "Bookings are blocked for this unit: Service charges unpaid" }]);
        expect(rules(ctx({ facility: gym({ status: "INACTIVE" }) }))).toEqual(["inactive"]);
    });

    it("lets the office override only notice, advance window and limits", () => {
        expect([...OVERRIDABLE_RULES].sort()).toEqual(["advance", "limit-day", "limit-week", "notice"]);
        for (const never of ["capacity", "closure", "blocked", "hours", "past", "type"] as const) expect(OVERRIDABLE_RULES).not.toContain(never);
    });
});

describe("limits per unit", () => {
    it("counts the unit's bookings of the facility per day and per week", () => {
        expect(limitProblems(gym(), 0, 2)).toEqual([]);
        expect(limitProblems(gym(), 1, 1).map((p) => p.rule)).toEqual(["limit-day"]);
        expect(limitProblems(gym(), 0, 3)).toEqual([{ rule: "limit-week", message: "Your unit already has 3 booking(s) that week (limit 3)" }]);
        expect(limitProblems(gym({ maxPerDay: null, maxPerWeek: null }), 9, 99)).toEqual([]);
    });

    it("finds the week from the General setting's week start", () => {
        expect(weekRange("2026-12-16", weekStartIndex("Sunday"))).toEqual({ first: "2026-12-13", last: "2026-12-19" });
        expect(weekRange("2026-12-13", weekStartIndex("Monday"))).toEqual({ first: "2026-12-07", last: "2026-12-13" });
        expect(weekRange("2026-12-18", weekStartIndex("Saturday"))).toEqual({ first: "2026-12-12", last: "2026-12-18" });
    });
});

describe("capacity", () => {
    const w = { startsAt: at("2026-12-14T15:00:00Z"), endsAt: at("2026-12-14T16:00:00Z") };
    const b = (from: string, to: string, pax: number) => ({ startsAt: at(`2026-12-14T${from}:00Z`), endsAt: at(`2026-12-14T${to}:00Z`), pax });

    it("adds places only while bookings really overlap (touching ends don't count)", () => {
        expect(peakPax(w, [b("14:00", "15:00", 5), b("16:00", "17:00", 5)])).toBe(0);
        expect(peakPax(w, [b("15:00", "15:30", 3), b("15:30", "16:00", 4)])).toBe(4); // one after the other
        expect(peakPax(w, [b("14:30", "15:30", 3), b("15:15", "16:00", 4), b("15:45", "16:30", 2)])).toBe(7);
    });

    it("exclusive (capacity 1): any overlapping open booking takes the time", () => {
        expect(capacityProblem(1, 1, w, [])).toBeNull();
        expect(capacityProblem(1, 1, w, [b("14:00", "15:00", 1)])).toBeNull();
        expect(capacityProblem(1, 1, w, [b("15:45", "17:00", 1)])).toEqual({ rule: "capacity", message: "This time is already booked — choose another time" });
    });

    it("shared: the peak + this booking's places must fit", () => {
        expect(capacityProblem(10, 3, w, [b("15:00", "16:00", 7)])).toBeNull();
        expect(capacityProblem(10, 3, w, [b("15:00", "16:00", 8)])).toEqual({ rule: "capacity", message: "Only 2 place(s) left at this time (you asked for 3)" });
        expect(capacityProblem(10, 1, w, [b("15:00", "16:00", 10)])?.message).toBe("This time is fully booked — choose another time");
    });
});

describe("closures", () => {
    const w = { startsAt: at("2026-12-14T15:00:00Z"), endsAt: at("2026-12-14T16:00:00Z") };

    it("refuses a window that overlaps a closure, with its reason", () => {
        const closure = { startsAt: at("2026-12-14T12:00:00Z"), endsAt: at("2026-12-14T15:30:00Z"), reason: "Pool cleaning" };
        expect(closureProblem(w, [closure], TZ)).toEqual({ rule: "closure", message: "Closed 14 Dec 2026, 15:00–18:30: Pool cleaning" });
        expect(closureProblem(w, [{ ...closure, endsAt: w.startsAt }], TZ)).toBeNull(); // ends exactly when the booking starts
    });

    it("reads closure windows in the company time zone (24:00 = end of the day), never already over or longer than a year", () => {
        const c = closureWindow({ startDate: "2026-12-20", startTime: "00:00", endDate: "2026-12-21", endTime: "24:00" }, TZ, NOW);
        expect(c).toEqual({ startsAt: at("2026-12-19T21:00:00Z"), endsAt: at("2026-12-21T21:00:00Z") });
        expect(closureWindow({ startDate: "2026-12-20", startTime: "10:00", endDate: "2026-12-20", endTime: "09:00" }, TZ, NOW)).toEqual({ error: "The closure must end after it starts" });
        expect(closureWindow({ startDate: "2026-12-01", startTime: "00:00", endDate: "2026-12-02", endTime: "24:00" }, TZ, NOW)).toEqual({ error: "This closure has already ended" });
        expect(closureWindow({ startDate: "2026-12-20", startTime: "00:00", endDate: "2027-12-31", endTime: "24:00" }, TZ, NOW)).toEqual({ error: "A closure can be at most a year long" });
    });
});

describe("dayCells (availability grid)", () => {
    it("cuts the day's hours in slots: free (places left), full, closed and past", () => {
        const f = gym({ capacity: 2 });
        const taken = [{ startsAt: at("2026-12-18T11:00:00Z"), endsAt: at("2026-12-18T12:00:00Z"), pax: 2 }]; // Fri 14:00–15:00 full
        const closures = [{ startsAt: at("2026-12-18T17:00:00Z"), endsAt: at("2026-12-18T19:00:00Z"), reason: "Event" }]; // 20:00–22:00
        const cells = dayCells(f, "2026-12-18", TZ, taken, closures, NOW);
        expect(cells).toHaveLength(8); // 14:00–22:00, 60-minute slots
        expect(cells[0]).toEqual({ start: "14:00", end: "15:00", state: "full", left: 0 });
        expect(cells[1]).toEqual({ start: "15:00", end: "16:00", state: "free", left: 2 });
        expect(cells.slice(6).map((c) => c.state)).toEqual(["closed", "closed"]);
        expect(dayCells(f, TODAY, TZ, [], [], NOW)[0]).toEqual({ start: "06:00", end: "07:00", state: "past", left: 2 });
    });

    it("has no cells on a closed day; FLEXIBLE facilities use 30-minute cells", () => {
        expect(dayCells(gym({ openingHours: [null, null, null, null, null, null, null] }), "2026-12-14", TZ, [], [], NOW)).toEqual([]);
        expect(dayCells(gym({ mode: "FLEXIBLE", slotMinutes: null }), "2026-12-14", TZ, [], [], NOW)).toHaveLength(32);
    });
});

describe("cancel cut-off", () => {
    it("lets residents cancel only until N hours before the start", () => {
        expect(cancelProblem(at("2026-12-14T07:00:00Z"), 24, NOW)).toBeNull(); // 25 hours ahead
        expect(cancelProblem(at("2026-12-14T05:00:00Z"), 24, NOW)).toBe("Bookings can be cancelled up to 24 hour(s) before the start — please call the office");
        expect(cancelProblem(at("2026-12-13T05:00:00Z"), 0, NOW)).toBe("This booking has already started — please call the office");
    });
});

describe("helpers", () => {
    it("checks a weekday's opening hours", () => {
        expect(dayHoursProblem(null)).toBeNull();
        expect(dayHoursProblem({ open: "06:00", close: "24:00" })).toBeNull();
        expect(dayHoursProblem({ open: "22:00", close: "06:00" })).toBe("Closing time must be after opening time");
        expect(dayHoursProblem({ open: "06:10", close: "22:00" })).toBe("Times go in steps of 15 minutes");
    });

    it("writes lengths and windows for messages", () => {
        expect([durationText(30), durationText(60), durationText(90), durationText(120)]).toEqual(["30 minutes", "1 hour", "1 h 30 min", "2 hours"]);
        expect(windowLabel({ startsAt: at("2026-12-14T15:00:00Z"), endsAt: at("2026-12-14T21:00:00Z") }, TZ)).toBe("14 Dec 2026, 18:00–24:00");
    });
});
