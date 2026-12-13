/**
 * File: src/facilities/history/history-events.spec.ts
 * Purpose: Checks the booking → history event mapping (title with the local times, status, place on a building history).
 *          Run: npm test
 */
import { bookingEvent, type BookingHistoryRow } from "./history-events.js";

const row: BookingHistoryRow = {
    id: "b1",
    code: "BKG-000007",
    status: "CONFIRMED",
    startsAt: new Date("2026-12-14T15:00:00Z"),
    endsAt: new Date("2026-12-14T21:00:00Z"),
    residentName: "Fatima Al-Kuwari",
    pax: 4,
    unit: { number: "U-0301" },
    facility: { id: "f1", name: "BBQ Area", unitId: "area-1", level: { code: "G" }, unit: { number: "A-G02" } },
};

describe("bookingEvent", () => {
    it("maps a booking to one history event at its start (company time zone)", () => {
        expect(bookingEvent(row, { kind: "unit" }, "Asia/Qatar")).toEqual({
            id: "facilities:b1:booking",
            type: "booking",
            kind: "booked",
            at: "2026-12-14T15:00:00.000Z",
            title: "BBQ Area 18:00–24:00 — U-0301, 4 people",
            code: "BKG-000007",
            href: "/bookings/b1",
            status: "CONFIRMED",
            place: null,
            who: "Fatima Al-Kuwari",
        });
    });

    it("names the facility's place on a building history (a building space links to the facility)", () => {
        expect(bookingEvent(row, { kind: "building" }, "Asia/Qatar").place).toEqual({ label: "G / A-G02 · BBQ Area", href: "/locations/units/area-1" });
        const space = { ...row, facility: { ...row.facility, unitId: null, unit: null, level: { code: "R" } } };
        expect(bookingEvent(space, { kind: "building" }, "Asia/Qatar").place).toEqual({ label: "R · BBQ Area", href: "/facilities/f1" });
    });
});
