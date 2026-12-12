/**
 * File: src/maintenance/defects/defect-status.ts
 * Purpose: The defect status flow in one place (Step 36; the front end has the same table in
 *          features/maintenance/defects/status.ts — keep both in step):
 *          REPORTED     → ELIGIBLE | NOT_ELIGIBLE | CANCELLED              (assessment by the office)
 *          ELIGIBLE     → SENT | NOT_ELIGIBLE | CANCELLED                  (sent to the contractor with a target date)
 *          NOT_ELIGIBLE → ELIGIBLE (override) | CONVERTED (work order) | CANCELLED
 *          SENT         → INSPECTED | RECTIFIED | NOT_ELIGIBLE | CONVERTED (back-charge)
 *          INSPECTED    → INSPECTED (another inspection) | RECTIFIED | NOT_ELIGIBLE | CONVERTED (back-charge)
 *          RECTIFIED    → CLOSED (verified) | REOPENED
 *          REOPENED     → INSPECTED | RECTIFIED | NOT_ELIGIBLE | CONVERTED (back-charge)
 *          CLOSED, CONVERTED and CANCELLED are final.
 *          NOT_ELIGIBLE from SENT / INSPECTED / REOPENED = a joint inspection agreed "not the contractor's liability".
 *          CONVERTED from SENT / INSPECTED / REOPENED = back-charge (the company fixes it, the cost goes to the contractor).
 */
import type { DefectStatus } from "../../generated/prisma/client.js";

// Allowed next statuses
export const DEFECT_TRANSITIONS: Record<DefectStatus, readonly DefectStatus[]> = {
    REPORTED: ["ELIGIBLE", "NOT_ELIGIBLE", "CANCELLED"],
    ELIGIBLE: ["SENT", "NOT_ELIGIBLE", "CANCELLED"],
    NOT_ELIGIBLE: ["ELIGIBLE", "CONVERTED", "CANCELLED"],
    SENT: ["INSPECTED", "RECTIFIED", "NOT_ELIGIBLE", "CONVERTED"],
    INSPECTED: ["INSPECTED", "RECTIFIED", "NOT_ELIGIBLE", "CONVERTED"],
    RECTIFIED: ["CLOSED", "REOPENED"],
    REOPENED: ["INSPECTED", "RECTIFIED", "NOT_ELIGIBLE", "CONVERTED"],
    CLOSED: [],
    CONVERTED: [],
    CANCELLED: [],
};

export const DEFECT_STATUS_LABEL: Record<DefectStatus, string> = {
    REPORTED: "Reported",
    ELIGIBLE: "Eligible",
    NOT_ELIGIBLE: "Not eligible",
    SENT: "Sent to contractor",
    INSPECTED: "Inspected",
    RECTIFIED: "Rectified",
    REOPENED: "Reopened",
    CLOSED: "Closed",
    CONVERTED: "Converted to work order",
    CANCELLED: "Cancelled",
};

// With the contractor: the target date counts (overdue after it)
export const CONTRACTOR_STATUSES: DefectStatus[] = ["SENT", "INSPECTED", "REOPENED"];

// Before it is sent: details, place and eligibility can still change
export const ASSESSMENT_STATUSES: DefectStatus[] = ["REPORTED", "ELIGIBLE", "NOT_ELIGIBLE"];

// Final: nothing can change any more
export const FINAL_DEFECT_STATUSES: DefectStatus[] = ["CLOSED", "CONVERTED", "CANCELLED"];

// Not final (open defects: counts, period close guard)
export const OPEN_DEFECT_STATUSES: DefectStatus[] = (Object.keys(DEFECT_TRANSITIONS) as DefectStatus[]).filter((s) => !FINAL_DEFECT_STATUSES.includes(s));

export const canMoveDefect = (from: DefectStatus, to: DefectStatus) => DEFECT_TRANSITIONS[from].includes(to);

// A conversion from the contractor's statuses is a back-charge
export const isBackCharge = (from: DefectStatus) => CONTRACTOR_STATUSES.includes(from);

// Readable 400 / 409 message for a move that isn't allowed
export function defectMoveError(code: string, from: DefectStatus, to: DefectStatus): string {
    if (FINAL_DEFECT_STATUSES.includes(from)) return `${code} is ${DEFECT_STATUS_LABEL[from].toLowerCase()} — it can't change any more`;
    if (from === to) return `${code} is already ${DEFECT_STATUS_LABEL[from].toLowerCase()}`;
    return `${code} can't go from "${DEFECT_STATUS_LABEL[from]}" to "${DEFECT_STATUS_LABEL[to]}"`;
}
