/**
 * File: src/leasing/commissions/commission-rules.ts
 * Purpose: THE agent commission rules (Step 40, #13), pure and unit-tested (commissions.spec.ts), in whole dirhams:
 *          - commissionAmount: % of the annual rent (12 × the monthly rent, rent-free months ignored), or N months of rent
 *          - commissionTermsProblem: what a contract may agree
 *          - commissionApproverProblem: four-eyes (setting "leasing") — who activated the lease may not approve it
 */
import { fromCents, toCents } from "../rent/money.js";

export type CommissionBasis = "PERCENT_OF_ANNUAL_RENT" | "MONTHS_OF_RENT";
export const MAX_COMMISSION_MONTHS = 12;

export function commissionAmount(basis: CommissionBasis, value: number, monthlyRent: number): number {
    const rent = toCents(monthlyRent);
    // The value has 2 decimals → whole hundredths, so the multiplication stays exact
    const hundredths = toCents(value);
    return fromCents(basis === "PERCENT_OF_ANNUAL_RENT" ? Math.round((rent * 12 * hundredths) / 10_000) : Math.round((rent * hundredths) / 100));
}

export function commissionTermsProblem(basis: CommissionBasis, value: number): string | null {
    if (value < 0) return "The commission can't be negative";
    if (basis === "PERCENT_OF_ANNUAL_RENT" && value > 100) return "A percentage is at most 100";
    if (basis === "MONTHS_OF_RENT" && value > MAX_COMMISSION_MONTHS) return `At most ${MAX_COMMISSION_MONTHS} months of rent`;
    return null;
}

// "5% of the annual rent" / "0.5 month(s) of rent"
export const commissionTermsText = (basis: CommissionBasis, value: number) => (basis === "PERCENT_OF_ANNUAL_RENT" ? `${value}% of the annual rent` : `${value} month(s) of rent`);

export const commissionApproverProblem = (fourEyes: boolean, activatedById: string | null, approverId: string) =>
    fourEyes && activatedById === approverId ? "You activated this lease — another approver must approve its commission" : null;
