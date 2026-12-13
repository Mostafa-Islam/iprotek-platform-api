/**
 * File: src/facilities/bookings/booking-status.ts
 * Purpose: The facility booking status flow in one place (the front end keeps the same table in
 *          features/facilities/status.ts — keep both in step):
 *          REQUESTED → CONFIRMED (approved) | REJECTED (reason) | CANCELLED
 *          CONFIRMED → COMPLETED | NO_SHOW (from the start time on) | CANCELLED
 *          COMPLETED, NO_SHOW, CANCELLED and REJECTED are final.
 *          Open (REQUESTED / CONFIRMED) = uses capacity, counts for limits and gets flagged by closures.
 */
import type { FacilityBookingStatus } from "../../generated/prisma/client.js";

export const BOOKING_TRANSITIONS: Record<FacilityBookingStatus, readonly FacilityBookingStatus[]> = {
    REQUESTED: ["CONFIRMED", "REJECTED", "CANCELLED"],
    CONFIRMED: ["COMPLETED", "NO_SHOW", "CANCELLED"],
    COMPLETED: [],
    NO_SHOW: [],
    CANCELLED: [],
    REJECTED: [],
};

export const BOOKING_STATUS_LABEL: Record<FacilityBookingStatus, string> = {
    REQUESTED: "Requested",
    CONFIRMED: "Confirmed",
    COMPLETED: "Completed",
    NO_SHOW: "No-show",
    CANCELLED: "Cancelled",
    REJECTED: "Rejected",
};

// Uses the facility (capacity, closures)
export const OPEN_BOOKING_STATUSES: FacilityBookingStatus[] = ["REQUESTED", "CONFIRMED"];

// Count toward the per-unit limits: open ones + the ones that happened (no-shows / cancelled / rejected don't)
export const LIMIT_BOOKING_STATUSES: FacilityBookingStatus[] = ["REQUESTED", "CONFIRMED", "COMPLETED"];

export const FINAL_BOOKING_STATUSES: FacilityBookingStatus[] = ["COMPLETED", "NO_SHOW", "CANCELLED", "REJECTED"];

export const canMoveBooking = (from: FacilityBookingStatus, to: FacilityBookingStatus) => BOOKING_TRANSITIONS[from].includes(to);

// Readable 409 message for a move that isn't allowed
export function bookingMoveError(from: FacilityBookingStatus, to: FacilityBookingStatus): string {
    if (FINAL_BOOKING_STATUSES.includes(from)) return `This booking is already ${BOOKING_STATUS_LABEL[from].toLowerCase()}`;
    return `A booking that is "${BOOKING_STATUS_LABEL[from]}" can't be set to "${BOOKING_STATUS_LABEL[to]}"`;
}
