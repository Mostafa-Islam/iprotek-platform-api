/**
 * File: src/leasing/deposits/deposit-rules.ts
 * Purpose: THE deposit rules (Step 39, requirement #10), pure and unit-tested (deposit-rules.spec.ts):
 *          - settlementAmounts: deductions + refund = what is held → never refund (or deduct) more than held; unpaid rent
 *            deducted can't be more than the tenant owes
 *          - topUpDue: agreed deposit − held (− what the renewed lease still holds: it moves over on activation). More held
 *            than agreed (a renewal with a lower deposit) stays held until settlement — never an automatic refund
 *          - approverProblem: four-eyes (setting "rent"): who asked for the refund may not approve it
 *          - depositState: what a deposit waits for ("to-refund" = the lease ended / the offer is off)
 */
import { fromCents, qar, sumCents, toCents } from "../rent/money.js";

export const DEDUCTION_KINDS = ["UNPAID_RENT", "DAMAGE", "CLEANING", "UTILITIES", "OTHER"] as const;
export type DeductionKind = (typeof DEDUCTION_KINDS)[number];
export const DEDUCTION_LABEL: Record<DeductionKind, string> = { UNPAID_RENT: "Unpaid rent", DAMAGE: "Damage", CLEANING: "Cleaning", UTILITIES: "Utilities", OTHER: "Other" };

export type Deduction = { kind: DeductionKind; amount: number };

export function settlementAmounts(held: number, deductions: Deduction[], rentOwed: number): { problem: string } | { problem: null; deducted: number; unpaidRent: number; refund: number } {
    const deducted = sumCents(deductions.map((d) => d.amount));
    const unpaidRent = sumCents(deductions.filter((d) => d.kind === "UNPAID_RENT").map((d) => d.amount));
    if (toCents(held) <= 0) return { problem: "Nothing is held for this deposit" };
    if (deducted > toCents(held)) return { problem: `The deductions (${qar(fromCents(deducted))}) are more than the deposit held (${qar(held)})` };
    if (unpaidRent > toCents(rentOwed)) return { problem: `The tenant owes ${qar(rentOwed)} of rent — not ${qar(fromCents(unpaidRent))}` };
    return { problem: null, deducted: fromCents(deducted), unpaidRent: fromCents(unpaidRent), refund: fromCents(toCents(held) - deducted) };
}

export const topUpDue = (agreed: number | null, held: number, carriedOver = 0) => fromCents(Math.max(0, toCents(agreed) - toCents(held) - toCents(carriedOver)));

export const approverProblem = (fourEyes: boolean, requestedById: string | null, approverId: string) =>
    fourEyes && requestedById === approverId ? "You asked for this refund — another approver must approve it" : null;

// Leases / offers whose deposit must be given back, deducted or forfeited
export const ENDED_CONTRACT_STATUSES = ["TERMINATED", "EXPIRED", "CANCELLED"] as const;
export const OFF_OFFER_STATUSES = ["WITHDRAWN", "REJECTED", "EXPIRED"] as const;

export function depositState(d: { status: string; heldAmount: number; contractStatus?: string | null; offerStatus?: string | null }): "held" | "to-refund" | "closed" {
    if (d.status !== "HELD" || toCents(d.heldAmount) <= 0) return "closed";
    if (d.contractStatus && (ENDED_CONTRACT_STATUSES as readonly string[]).includes(d.contractStatus)) return "to-refund";
    if (d.offerStatus && (OFF_OFFER_STATUSES as readonly string[]).includes(d.offerStatus)) return "to-refund";
    return "held";
}
