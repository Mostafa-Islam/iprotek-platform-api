/**
 * File: src/leasing/cheques/cheque-status.ts
 * Purpose: THE flow of a post-dated rent cheque (Step 39, requirement #12), pure and unit-tested (cheque-status.spec.ts).
 *          ⚠ COPY in the front end features/leasing/rent/cheque-status.ts — change both.
 *          RECEIVED (in hand) → DEPOSITED (at the bank) → CLEARED (= a payment) / BOUNCED; CLEARED → BOUNCED (returned late by
 *          the bank: the payment is reversed); BOUNCED → REPLACED (a new cheque) — or the balance is paid another way;
 *          RECEIVED → RETURNED_TO_TENANT / CANCELLED (recorded by mistake).
 */

export const CHEQUE_STATUSES = ["RECEIVED", "DEPOSITED", "CLEARED", "BOUNCED", "REPLACED", "RETURNED_TO_TENANT", "CANCELLED"] as const;
export type ChequeStatus = (typeof CHEQUE_STATUSES)[number];

export const CHEQUE_TRANSITIONS: Record<ChequeStatus, readonly ChequeStatus[]> = {
    RECEIVED: ["DEPOSITED", "RETURNED_TO_TENANT", "CANCELLED"],
    DEPOSITED: ["CLEARED", "BOUNCED"],
    CLEARED: ["BOUNCED"],
    BOUNCED: ["REPLACED"],
    REPLACED: [],
    RETURNED_TO_TENANT: [],
    CANCELLED: [],
};

export const CHEQUE_STATUS_LABEL: Record<ChequeStatus, string> = {
    RECEIVED: "In hand",
    DEPOSITED: "Deposited",
    CLEARED: "Cleared",
    BOUNCED: "Bounced",
    REPLACED: "Replaced",
    RETURNED_TO_TENANT: "Returned to tenant",
    CANCELLED: "Cancelled",
};

// Still worth something: in hand, at the bank or cleared
export const LIVE_CHEQUE_STATUSES: ChequeStatus[] = ["RECEIVED", "DEPOSITED", "CLEARED"];

export const canMoveCheque = (from: ChequeStatus, to: ChequeStatus) => CHEQUE_TRANSITIONS[from].includes(to);

export function chequeMoveProblem(from: ChequeStatus, to: ChequeStatus): string | null {
    if (canMoveCheque(from, to)) return null;
    if (CHEQUE_TRANSITIONS[from].length === 0) return `This cheque is already ${CHEQUE_STATUS_LABEL[from].toLowerCase()}`;
    return `A cheque that is "${CHEQUE_STATUS_LABEL[from]}" can't be set to "${CHEQUE_STATUS_LABEL[to]}"`;
}

// Why a cheque in hand must go back to the tenant instead of to the bank (null = it can be deposited)
export function returnReason(c: { status: ChequeStatus; contractStatus: string; installmentNumber: number; installmentStatus: string | null }): string | null {
    if (c.status !== "RECEIVED") return null;
    if (c.contractStatus === "CANCELLED") return "The lease was cancelled";
    if (c.installmentStatus === "CANCELLED") return `Installment ${c.installmentNumber} was cancelled — the lease ended`;
    if (c.installmentStatus === "WAIVED") return `Installment ${c.installmentNumber} was waived`;
    if (c.installmentStatus === "PAID") return `Installment ${c.installmentNumber} is already paid`;
    return null;
}
