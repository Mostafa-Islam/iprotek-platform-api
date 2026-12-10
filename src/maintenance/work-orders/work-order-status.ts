/**
 * File: src/maintenance/work-orders/work-order-status.ts
 * Purpose: The work-order status flow in one place (the front end has the same table in
 *          features/maintenance/work-orders/status.ts — keep both in step):
 *          OPEN → IN_PROGRESS → (ON_HOLD ↔ IN_PROGRESS) → COMPLETED → CLOSED (approval)
 *          COMPLETED → IN_PROGRESS (reopen); OPEN / IN_PROGRESS / ON_HOLD → CANCELLED.
 *          CLOSED and CANCELLED are final.
 */
import type { WorkOrderStatus } from "../../generated/prisma/client.js";

// Allowed next statuses
export const TRANSITIONS: Record<WorkOrderStatus, readonly WorkOrderStatus[]> = {
    OPEN: ["IN_PROGRESS", "CANCELLED"],
    IN_PROGRESS: ["ON_HOLD", "COMPLETED", "CANCELLED"],
    ON_HOLD: ["IN_PROGRESS", "CANCELLED"],
    COMPLETED: ["CLOSED", "IN_PROGRESS"],
    CLOSED: [],
    CANCELLED: [],
};

export const STATUS_LABEL: Record<WorkOrderStatus, string> = {
    OPEN: "Open",
    IN_PROGRESS: "In Progress",
    ON_HOLD: "On Hold",
    COMPLETED: "Completed",
    CLOSED: "Closed",
    CANCELLED: "Cancelled",
};

// Not finished yet (overdue, "open work orders" counts)
export const OPEN_STATUSES: WorkOrderStatus[] = ["OPEN", "IN_PROGRESS", "ON_HOLD"];

// Work is happening → the asset is Under Maintenance
export const BUSY_STATUSES: WorkOrderStatus[] = ["IN_PROGRESS", "ON_HOLD"];

// Final: no edits, no status changes
export const FINAL_STATUSES: WorkOrderStatus[] = ["CLOSED", "CANCELLED"];

export const canMove = (from: WorkOrderStatus, to: WorkOrderStatus) => TRANSITIONS[from].includes(to);

// Readable 400 message for a move that isn't allowed
export function moveError(from: WorkOrderStatus, to: WorkOrderStatus): string {
    if (FINAL_STATUSES.includes(from)) return `${STATUS_LABEL[from]} work orders can't change status`;
    if (from === to) return `The work order is already ${STATUS_LABEL[from]}`;
    if (from === "OPEN" && (to === "COMPLETED" || to === "ON_HOLD")) return `Can't move a work order from Open to ${STATUS_LABEL[to]} — start it first`;
    if (to === "CLOSED") return "Only completed work orders can be closed";
    const allowed = TRANSITIONS[from].map((s) => STATUS_LABEL[s]).join(", ");
    return `Can't move a work order from ${STATUS_LABEL[from]} to ${STATUS_LABEL[to]} — allowed: ${allowed}`;
}

// ---------- Completing ----------

// What the API knows when someone moves a work order to COMPLETED
export type CompletionFacts = {
    notes: string | null; // completion notes (trimmed; empty = null)
    openTasks: number; // checklist items not ticked
    afterPhotos: number; // AFTER photos on the work order
    requireAfterPhoto: boolean; // Work Orders setting "Require an after photo to complete"
};

// First reason why the work order can't be completed yet (→ 400), or null when it can
export function completionProblem(f: CompletionFacts): string | null {
    if (!f.notes) return "Add completion notes to complete the work order";
    if (f.openTasks > 0) return `Tick all checklist items before completing (${f.openTasks} left)`;
    if (f.requireAfterPhoto && f.afterPhotos === 0) return "Add an after photo before completing";
    return null;
}
