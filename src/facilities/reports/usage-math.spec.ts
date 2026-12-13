/**
 * File: src/facilities/reports/usage-math.spec.ts
 * Purpose: Checks THE Facility Usage figures: booked vs used (CONFIRMED and over = used, "not marked"), hours, people,
 *          the no-show rate (null when nothing happened), fees, per facility and per weekday.
 *          Run: npm test
 */
import { byWeekday, isUsed, perFacility, usageFigures, type UsageRow } from "./usage-math.js";

const NOW = new Date("2026-12-13T12:00:00Z");
const row = (over: Partial<UsageRow>): UsageRow => ({
    facilityId: "gym",
    facilityName: "Gym",
    buildingName: "Pearl Tower",
    status: "COMPLETED",
    startsAt: new Date("2026-12-10T15:00:00Z"),
    endsAt: new Date("2026-12-10T16:00:00Z"),
    pax: 1,
    fee: null,
    weekday: 4,
    ...over,
});

describe("usageFigures", () => {
    it("counts booked, used, not marked, cancelled, rejected and waiting", () => {
        const f = usageFigures(
            [
                row({}),
                row({ status: "CONFIRMED" }), // over → used, not marked
                row({ status: "CONFIRMED", startsAt: new Date("2026-12-14T15:00:00Z"), endsAt: new Date("2026-12-14T16:00:00Z") }), // future → booked only
                row({ status: "NO_SHOW" }),
                row({ status: "CANCELLED" }),
                row({ status: "REJECTED" }),
                row({ status: "REQUESTED", startsAt: new Date("2026-12-20T15:00:00Z"), endsAt: new Date("2026-12-20T17:00:00Z") }),
            ],
            NOW,
        );
        expect(f).toMatchObject({ booked: 5, used: 2, notMarked: 1, completed: 1, noShows: 1, cancelled: 1, rejected: 1, waiting: 1 });
        expect(f.hoursBooked).toBe(6); // 1 + 1 + 1 + 1 + 2
        expect(f.hoursUsed).toBe(2);
        expect(f.noShowRate).toBe(33.3); // 1 of 3 that happened
    });

    it("has no no-show rate when nothing happened yet, and sums people and fees of the used ones only", () => {
        expect(usageFigures([row({ status: "REQUESTED" })], NOW).noShowRate).toBeNull();
        const f = usageFigures([row({ pax: 3, fee: 500 }), row({ status: "CANCELLED", pax: 9, fee: 500 }), row({ status: "NO_SHOW", fee: 500 })], NOW);
        expect(f.people).toBe(3);
        expect(f.fees).toBe(500);
    });

    it("treats only COMPLETED and CONFIRMED-and-over as used", () => {
        expect(isUsed({ status: "CONFIRMED", endsAt: NOW }, NOW)).toBe(true); // ends exactly now
        expect(isUsed({ status: "CONFIRMED", endsAt: new Date(NOW.getTime() + 1) }, NOW)).toBe(false);
        expect(isUsed({ status: "NO_SHOW", endsAt: new Date(0) }, NOW)).toBe(false);
    });
});

describe("perFacility and byWeekday", () => {
    it("groups by facility, most booked first", () => {
        const lines = perFacility([row({}), row({ facilityId: "pool", facilityName: "Pool" }), row({ facilityId: "pool", facilityName: "Pool", status: "NO_SHOW" })], NOW);
        expect(lines.map((l) => [l.facility, l.booked, l.used, l.noShows])).toEqual([
            ["Pool", 2, 1, 1],
            ["Gym", 1, 1, 0],
        ]);
    });

    it("lists all 7 weekdays and leaves cancelled / rejected out", () => {
        const days = byWeekday([row({ weekday: 5 }), row({ weekday: 5 }), row({ weekday: 0, status: "CANCELLED" })]);
        expect(days).toHaveLength(7);
        expect(days[5]).toEqual({ label: "Fri", value: 2 });
        expect(days[0].value).toBe(0);
    });
});
