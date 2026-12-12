/**
 * File: src/maintenance/appointments/appointment-status.ts
 * Purpose: The appointment status flow in one place (the front end has the same table in
 *          features/maintenance/appointments/status.ts — keep both in step):
 *          TO_BOOK   → PROPOSED (time offered) | CONFIRMED (agreed by phone) | CANCELLED
 *          PROPOSED  → CONFIRMED | PROPOSED (reschedule) | TO_BOOK (resident asks for another time) | DONE | NO_ACCESS | CANCELLED
 *          CONFIRMED → CONFIRMED / PROPOSED (reschedule) | TO_BOOK (resident asks) | DONE | NO_ACCESS | CANCELLED
 *          DONE, NO_ACCESS and CANCELLED are final (NO_ACCESS → the service opens a new TO_BOOK appointment).
 *          A reschedule is not a status of its own: the visit goes back to PROPOSED (or stays CONFIRMED when agreed
 *          by phone) and a RESCHEDULED event keeps the old window.
 */
import type { AppointmentStatus } from "../../generated/prisma/client.js";

// Allowed next statuses
export const APPOINTMENT_TRANSITIONS: Record<AppointmentStatus, readonly AppointmentStatus[]> = {
    TO_BOOK: ["PROPOSED", "CONFIRMED", "CANCELLED"],
    PROPOSED: ["CONFIRMED", "PROPOSED", "TO_BOOK", "DONE", "NO_ACCESS", "CANCELLED"],
    CONFIRMED: ["CONFIRMED", "PROPOSED", "TO_BOOK", "DONE", "NO_ACCESS", "CANCELLED"],
    DONE: [],
    NO_ACCESS: [],
    CANCELLED: [],
};

export const APPOINTMENT_STATUS_LABEL: Record<AppointmentStatus, string> = {
    TO_BOOK: "To book",
    PROPOSED: "Proposed",
    CONFIRMED: "Confirmed",
    DONE: "Done",
    NO_ACCESS: "No access",
    CANCELLED: "Cancelled",
};

// Still needs something (closedAt null) — at most one per work order (database partial unique index)
export const OPEN_APPOINTMENT_STATUSES: AppointmentStatus[] = ["TO_BOOK", "PROPOSED", "CONFIRMED"];

// Has a time (technician calendar, clash check, "today's visits")
export const SCHEDULED_STATUSES: AppointmentStatus[] = ["PROPOSED", "CONFIRMED"];

// Final: nothing can change any more
export const FINAL_APPOINTMENT_STATUSES: AppointmentStatus[] = ["DONE", "NO_ACCESS", "CANCELLED"];

export const canMoveAppointment = (from: AppointmentStatus, to: AppointmentStatus) => APPOINTMENT_TRANSITIONS[from].includes(to);

// Readable 400 / 409 message for a move that isn't allowed
export function appointmentMoveError(from: AppointmentStatus, to: AppointmentStatus): string {
    if (FINAL_APPOINTMENT_STATUSES.includes(from)) return `This visit is already ${APPOINTMENT_STATUS_LABEL[from].toLowerCase()}`;
    return `A visit that is "${APPOINTMENT_STATUS_LABEL[from]}" can't be set to "${APPOINTMENT_STATUS_LABEL[to]}"`;
}
