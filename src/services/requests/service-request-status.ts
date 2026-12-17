/**
 * File: src/services/requests/service-request-status.ts
 * Purpose: The service request flow in one place (⚠ the front end keeps the same table in features/services/status.ts):
 *          REQUESTED → APPROVED | REJECTED (reason) | CANCELLED
 *          APPROVED → SCHEDULED (a staff member or vendor is assigned) | CANCELLED
 *          SCHEDULED → SCHEDULED (someone else) | IN_PROGRESS | CANCELLED
 *          IN_PROGRESS → DONE | CANCELLED
 *          DONE, REJECTED and CANCELLED are final. A service without approval starts as APPROVED.
 *          Every request that isn't rejected or cancelled uses a place of its slot (USES_SLOT).
 */
import type { ServiceRequestStatus } from "../../generated/prisma/client.js";

export const REQUEST_TRANSITIONS: Record<ServiceRequestStatus, readonly ServiceRequestStatus[]> = {
    REQUESTED: ["APPROVED", "REJECTED", "CANCELLED"],
    APPROVED: ["SCHEDULED", "CANCELLED"],
    SCHEDULED: ["SCHEDULED", "IN_PROGRESS", "CANCELLED"],
    IN_PROGRESS: ["DONE", "CANCELLED"],
    DONE: [],
    REJECTED: [],
    CANCELLED: [],
};

export const REQUEST_STATUS_LABEL: Record<ServiceRequestStatus, string> = {
    REQUESTED: "Requested",
    APPROVED: "Approved",
    REJECTED: "Rejected",
    SCHEDULED: "Scheduled",
    IN_PROGRESS: "In progress",
    DONE: "Done",
    CANCELLED: "Cancelled",
};

export const OPEN_REQUEST_STATUSES: ServiceRequestStatus[] = ["REQUESTED", "APPROVED", "SCHEDULED", "IN_PROGRESS"];
export const USES_SLOT: ServiceRequestStatus[] = [...OPEN_REQUEST_STATUSES, "DONE"];

// The resident may cancel these themselves, before the cut-off
export const RESIDENT_CANCELS: ServiceRequestStatus[] = ["REQUESTED", "APPROVED", "SCHEDULED"];

export const canMoveServiceRequest = (from: ServiceRequestStatus, to: ServiceRequestStatus) => REQUEST_TRANSITIONS[from].includes(to);

// Readable 409 message
export function serviceRequestMoveError(code: string, from: ServiceRequestStatus, to: ServiceRequestStatus): string {
    if (REQUEST_TRANSITIONS[from].length === 0) return `${code} is already ${REQUEST_STATUS_LABEL[from].toLowerCase()}`;
    if (to === "IN_PROGRESS") return `Assign ${code} to a staff member or a vendor first`;
    if (to === "DONE") return `Start ${code} first`;
    if (to === "SCHEDULED") return `Approve ${code} first`;
    return `${code} is ${REQUEST_STATUS_LABEL[from].toLowerCase()} — it can't be set to ${REQUEST_STATUS_LABEL[to].toLowerCase()}`;
}
