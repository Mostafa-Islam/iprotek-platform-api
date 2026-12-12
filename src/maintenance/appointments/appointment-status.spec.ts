/**
 * File: src/maintenance/appointments/appointment-status.spec.ts
 * Purpose: Checks the appointment status flow (booking, confirming, rescheduling, the resident's "another time",
 *          outcomes) and that DONE / NO_ACCESS / CANCELLED are final.
 *          Run: npm test
 */
import { APPOINTMENT_TRANSITIONS, appointmentMoveError, canMoveAppointment, FINAL_APPOINTMENT_STATUSES, OPEN_APPOINTMENT_STATUSES } from "./appointment-status.js";

describe("appointment status flow", () => {
    it("books a visit: proposed, or confirmed at once after a phone call", () => {
        expect(canMoveAppointment("TO_BOOK", "PROPOSED")).toBe(true);
        expect(canMoveAppointment("TO_BOOK", "CONFIRMED")).toBe(true);
        expect(canMoveAppointment("PROPOSED", "CONFIRMED")).toBe(true);
    });

    it("allows rescheduling and the resident asking for another time", () => {
        expect(canMoveAppointment("PROPOSED", "PROPOSED")).toBe(true);
        expect(canMoveAppointment("CONFIRMED", "PROPOSED")).toBe(true);
        expect(canMoveAppointment("CONFIRMED", "CONFIRMED")).toBe(true);
        expect(canMoveAppointment("PROPOSED", "TO_BOOK")).toBe(true);
        expect(canMoveAppointment("CONFIRMED", "TO_BOOK")).toBe(true);
    });

    it("records an outcome only for a visit with a time", () => {
        expect(canMoveAppointment("TO_BOOK", "DONE")).toBe(false);
        expect(canMoveAppointment("TO_BOOK", "NO_ACCESS")).toBe(false);
        for (const from of ["PROPOSED", "CONFIRMED"] as const) {
            expect(canMoveAppointment(from, "DONE")).toBe(true);
            expect(canMoveAppointment(from, "NO_ACCESS")).toBe(true);
        }
    });

    it("cancels any open visit", () => {
        for (const from of OPEN_APPOINTMENT_STATUSES) expect(canMoveAppointment(from, "CANCELLED")).toBe(true);
    });

    it("keeps DONE, NO_ACCESS and CANCELLED final, with a clear message", () => {
        for (const from of FINAL_APPOINTMENT_STATUSES) {
            expect(APPOINTMENT_TRANSITIONS[from]).toEqual([]);
            expect(appointmentMoveError(from, "PROPOSED")).toContain("already");
        }
        expect(appointmentMoveError("TO_BOOK", "DONE")).toBe('A visit that is "To book" can\'t be set to "Done"');
    });
});
