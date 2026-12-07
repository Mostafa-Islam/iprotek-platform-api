/**
 * File: src/maintenance/work-requests/work-request-status.ts
 * Purpose: The work-request status flow in one place (the front end has the same table in
 *          features/maintenance/work-requests/status.ts — keep both in step):
 *          SUBMITTED → APPROVED → CONVERTED · SUBMITTED → CONVERTED (directly)
 *          SUBMITTED / APPROVED → REJECTED (reason required)
 *          SUBMITTED → CANCELLED (the requester withdraws it)
 *          REJECTED / CONVERTED / CANCELLED are final. Only SUBMITTED can be edited by the requester.
 */
import type { WorkRequestStatus } from "../../generated/prisma/client.js";

export const TRANSITIONS: Record<WorkRequestStatus, readonly WorkRequestStatus[]> = {
    SUBMITTED: ["APPROVED", "REJECTED", "CONVERTED", "CANCELLED"],
    APPROVED: ["REJECTED", "CONVERTED"],
    REJECTED: [],
    CONVERTED: [],
    CANCELLED: [],
};

export const REQUEST_STATUS_LABEL: Record<WorkRequestStatus, string> = {
    SUBMITTED: "Submitted",
    APPROVED: "Approved",
    REJECTED: "Rejected",
    CONVERTED: "Converted",
    CANCELLED: "Cancelled",
};

export const FINAL_REQUEST_STATUSES: WorkRequestStatus[] = ["REJECTED", "CONVERTED", "CANCELLED"];

export const canMoveRequest = (from: WorkRequestStatus, to: WorkRequestStatus) => TRANSITIONS[from].includes(to);

// Readable 409 message when the request is no longer in a state that allows the action
export function requestMoveError(requestNumber: string, from: WorkRequestStatus, to: WorkRequestStatus): string {
    if (from === "CONVERTED") return `${requestNumber} is already converted to a work order`;
    if (FINAL_REQUEST_STATUSES.includes(from)) return `${requestNumber} is ${REQUEST_STATUS_LABEL[from].toLowerCase()} — it can't change any more`;
    if (to === "CANCELLED") return `Only submitted requests can be withdrawn — ${requestNumber} is ${REQUEST_STATUS_LABEL[from].toLowerCase()}`;
    if (from === to) return `${requestNumber} is already ${REQUEST_STATUS_LABEL[from].toLowerCase()}`;
    return `${requestNumber} can't go from ${REQUEST_STATUS_LABEL[from]} to ${REQUEST_STATUS_LABEL[to]}`;
}
