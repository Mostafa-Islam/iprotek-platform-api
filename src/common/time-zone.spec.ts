/**
 * File: src/common/time-zone.spec.ts
 * Purpose: Unit tests of the company-time-zone date filters (Qatar = UTC+3, no summer time; London has one).
 */
import { addDays, localToInstant, zonedDayRange, zonedMidnight } from "./time-zone.js";

describe("zonedMidnight", () => {
    it("is 21:00 UTC the day before in Qatar", () => {
        expect(zonedMidnight("2026-12-09", "Asia/Qatar").toISOString()).toBe("2026-12-08T21:00:00.000Z");
    });

    it("is midnight UTC in UTC", () => {
        expect(zonedMidnight("2026-12-09", "UTC").toISOString()).toBe("2026-12-09T00:00:00.000Z");
    });

    it("follows summer time (London: winter +0, summer +1)", () => {
        expect(zonedMidnight("2026-01-15", "Europe/London").toISOString()).toBe("2026-01-15T00:00:00.000Z");
        expect(zonedMidnight("2026-07-15", "Europe/London").toISOString()).toBe("2026-07-14T23:00:00.000Z");
    });
});

describe("zonedDayRange", () => {
    it("covers the whole 'to' day (end = start of the next day)", () => {
        expect(zonedDayRange("2026-12-01", "2026-12-09", "Asia/Qatar")).toEqual({
            gte: new Date("2026-11-30T21:00:00.000Z"),
            lt: new Date("2026-12-09T21:00:00.000Z"),
        });
    });

    it("leaves out a missing side", () => {
        expect(zonedDayRange(undefined, undefined, "Asia/Qatar")).toEqual({});
        expect(Object.keys(zonedDayRange("2026-12-01", undefined, "Asia/Qatar"))).toEqual(["gte"]);
    });
});

describe("localToInstant", () => {
    it("reads a typed local date and time in the time zone", () => {
        expect(localToInstant("2026-12-20T18:30", "Asia/Qatar").toISOString()).toBe("2026-12-20T15:30:00.000Z");
        expect(localToInstant("2026-12-21T01:15", "Asia/Qatar").toISOString()).toBe("2026-12-20T22:15:00.000Z"); // the day before in UTC
    });
});

describe("addDays", () => {
    it("crosses month and year ends", () => {
        expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
        expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    });
});
