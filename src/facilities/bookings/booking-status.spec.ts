/**
 * File: src/facilities/bookings/booking-status.spec.ts
 * Purpose: Checks the facility booking status flow (the front end has a copy in features/facilities/status.ts).
 *          Run: npm test
 */
import { BOOKING_TRANSITIONS, bookingMoveError, canMoveBooking, FINAL_BOOKING_STATUSES, LIMIT_BOOKING_STATUSES, OPEN_BOOKING_STATUSES } from "./booking-status.js";

describe("booking status flow", () => {
    it("allows the normal moves", () => {
        expect(canMoveBooking("REQUESTED", "CONFIRMED")).toBe(true);
        expect(canMoveBooking("REQUESTED", "REJECTED")).toBe(true);
        expect(canMoveBooking("REQUESTED", "CANCELLED")).toBe(true);
        expect(canMoveBooking("CONFIRMED", "COMPLETED")).toBe(true);
        expect(canMoveBooking("CONFIRMED", "NO_SHOW")).toBe(true);
        expect(canMoveBooking("CONFIRMED", "CANCELLED")).toBe(true);
    });

    it("refuses the others, and nothing moves out of a final status", () => {
        expect(canMoveBooking("REQUESTED", "COMPLETED")).toBe(false); // approve first
        expect(canMoveBooking("CONFIRMED", "REJECTED")).toBe(false); // cancel instead
        for (const s of FINAL_BOOKING_STATUSES) expect(BOOKING_TRANSITIONS[s]).toEqual([]);
        expect(bookingMoveError("CANCELLED", "CONFIRMED")).toBe("This booking is already cancelled");
        expect(bookingMoveError("REQUESTED", "NO_SHOW")).toBe('A booking that is "Requested" can\'t be set to "No-show"');
    });

    it("counts open ones for capacity and open + completed ones for the limits", () => {
        expect(OPEN_BOOKING_STATUSES).toEqual(["REQUESTED", "CONFIRMED"]);
        expect(LIMIT_BOOKING_STATUSES).toEqual(["REQUESTED", "CONFIRMED", "COMPLETED"]);
    });
});
