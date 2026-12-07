/**
 * File: src/maintenance/ppm/ppm-schedule.spec.ts
 * Purpose: Unit tests of the PPM due-date maths: anchored month ends, leap years (incl. 2100),
 *          weeks across the year end, custom day intervals, firstOnOrAfter / upcoming / end date,
 *          lead-time limit and labels. Run: npm test
 */
import {
    firstOnOrAfter,
    frequencyLabel,
    indexOnOrAfter,
    isoDate,
    minPeriodDays,
    occurrence,
    parseDate,
    upcoming,
    type FrequencyUnit,
    type Schedule,
} from "./ppm-schedule.js";

// Plan helper: plan("MONTH", 1, "2027-01-31")
const plan = (frequencyUnit: FrequencyUnit, interval: number, start: string): Schedule => ({ frequencyUnit, interval, startDate: parseDate(start) });

// First n due dates as "YYYY-MM-DD"
const first = (s: Schedule, n: number) => Array.from({ length: n }, (_, k) => isoDate(occurrence(s, k)));

describe("occurrence", () => {
    it("monthly from 31 Jan keeps the 31st when the month has it (anchored, no drift)", () => {
        expect(first(plan("MONTH", 1, "2027-01-31"), 6)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31", "2027-06-30"]);
    });

    it("monthly from 31 Jan uses 29 Feb in a leap year", () => {
        expect(first(plan("MONTH", 1, "2028-01-31"), 3)).toEqual(["2028-01-31", "2028-02-29", "2028-03-31"]);
    });

    it("quarterly from 30 Nov lands on the last day of February", () => {
        expect(first(plan("MONTH", 3, "2026-11-30"), 4)).toEqual(["2026-11-30", "2027-02-28", "2027-05-30", "2027-08-30"]);
        expect(isoDate(occurrence(plan("MONTH", 3, "2027-11-30"), 1))).toBe("2028-02-29");
    });

    it("yearly from 29 Feb → 28 Feb in normal years, 29 Feb in leap years", () => {
        expect(first(plan("YEAR", 1, "2028-02-29"), 5)).toEqual(["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]);
    });

    it("2100 is not a leap year (divisible by 100), 2000 was", () => {
        expect(isoDate(occurrence(plan("YEAR", 4, "2096-02-29"), 1))).toBe("2100-02-28");
        expect(isoDate(occurrence(plan("YEAR", 4, "1996-02-29"), 1))).toBe("2000-02-29");
    });

    it("weekly across the year end", () => {
        expect(first(plan("WEEK", 1, "2026-12-24"), 3)).toEqual(["2026-12-24", "2026-12-31", "2027-01-07"]);
    });

    it("every 2 weeks and every 10 days", () => {
        expect(first(plan("WEEK", 2, "2027-02-15"), 3)).toEqual(["2027-02-15", "2027-03-01", "2027-03-15"]);
        expect(first(plan("DAY", 10, "2028-02-25"), 3)).toEqual(["2028-02-25", "2028-03-06", "2028-03-16"]);
    });

    it("every 6 months across the year", () => {
        expect(first(plan("MONTH", 6, "2026-08-31"), 3)).toEqual(["2026-08-31", "2027-02-28", "2027-08-31"]);
    });
});

describe("firstOnOrAfter / indexOnOrAfter", () => {
    const monthly = plan("MONTH", 1, "2027-01-31");

    it("before the start → the start date", () => {
        expect(indexOnOrAfter(monthly, parseDate("2026-06-01"))).toBe(0);
        expect(isoDate(firstOnOrAfter(monthly, parseDate("2026-06-01")))).toBe("2027-01-31");
    });

    it("on a due date → that same date", () => {
        expect(isoDate(firstOnOrAfter(monthly, parseDate("2027-02-28")))).toBe("2027-02-28");
    });

    it("one day after a due date → the next one", () => {
        expect(isoDate(firstOnOrAfter(monthly, parseDate("2027-03-01")))).toBe("2027-03-31");
        expect(isoDate(firstOnOrAfter(plan("DAY", 10, "2027-01-01"), parseDate("2027-01-02")))).toBe("2027-01-11");
    });

    it("far in the future still finds the exact index (months)", () => {
        const k = indexOnOrAfter(monthly, parseDate("2035-07-15"));
        expect(isoDate(occurrence(monthly, k))).toBe("2035-07-31");
        expect(occurrence(monthly, k - 1) < parseDate("2035-07-15")).toBe(true);
    });
});

describe("upcoming", () => {
    it("next 3 dates, cut at the end date", () => {
        const s = plan("WEEK", 1, "2027-01-04");
        expect(upcoming(s, parseDate("2027-01-05"), 3).map(isoDate)).toEqual(["2027-01-11", "2027-01-18", "2027-01-25"]);
        expect(upcoming(s, parseDate("2027-01-05"), 3, parseDate("2027-01-20")).map(isoDate)).toEqual(["2027-01-11", "2027-01-18"]);
    });
});

describe("minPeriodDays and labels", () => {
    it("shortest gap between due dates", () => {
        expect(minPeriodDays("DAY", 1)).toBe(1);
        expect(minPeriodDays("WEEK", 2)).toBe(14);
        expect(minPeriodDays("MONTH", 3)).toBe(84);
        expect(minPeriodDays("YEAR", 1)).toBe(365);
    });

    it("readable frequency", () => {
        expect(frequencyLabel("DAY", 1)).toBe("Daily");
        expect(frequencyLabel("MONTH", 3)).toBe("Quarterly");
        expect(frequencyLabel("WEEK", 2)).toBe("Every 2 weeks");
        expect(frequencyLabel("DAY", 45)).toBe("Every 45 days");
    });
});
