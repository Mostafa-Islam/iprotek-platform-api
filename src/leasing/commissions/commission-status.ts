/**
 * File: src/leasing/commissions/commission-status.ts
 * Purpose: THE flow of an agent's commission (Step 40), unit-tested: DUE → APPROVED → PAID; DUE / APPROVED → CANCELLED.
 *          ⚠ Copied in the front end features/leasing/owner-billing/commission-status.ts (buttons) — change both.
 *          PAID = the agent got the money. An owner-paid commission is billed to the owner once APPROVED, before or after it.
 */
export const COMMISSION_STATUSES = ["DUE", "APPROVED", "PAID", "CANCELLED"] as const;
export type CommissionStatus = (typeof COMMISSION_STATUSES)[number];

export const COMMISSION_TRANSITIONS: Record<CommissionStatus, readonly CommissionStatus[]> = {
    DUE: ["APPROVED", "CANCELLED"],
    APPROVED: ["PAID", "CANCELLED"],
    PAID: [],
    CANCELLED: [],
};

export const COMMISSION_STATUS_LABEL: Record<CommissionStatus, string> = { DUE: "Due", APPROVED: "Approved", PAID: "Paid", CANCELLED: "Cancelled" };

// Still to pay to the agent
export const OPEN_COMMISSION_STATUSES: CommissionStatus[] = ["DUE", "APPROVED"];
// Agreed → goes on the owner's next invoice (payer OWNER)
export const BILLABLE_COMMISSION_STATUSES: CommissionStatus[] = ["APPROVED", "PAID"];

export const canMoveCommission = (from: CommissionStatus, to: CommissionStatus) => COMMISSION_TRANSITIONS[from].includes(to);

export function commissionMoveProblem(from: CommissionStatus, to: CommissionStatus): string | null {
    if (canMoveCommission(from, to)) return null;
    if (COMMISSION_TRANSITIONS[from].length === 0) return `This commission is already ${COMMISSION_STATUS_LABEL[from].toLowerCase()}`;
    if (from === "DUE" && to === "PAID") return "An approver must approve this commission first";
    return `A commission that is "${COMMISSION_STATUS_LABEL[from]}" can't be set to "${COMMISSION_STATUS_LABEL[to]}"`;
}
