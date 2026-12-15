/**
 * File: src/leasing/rent/arrears-restriction.ts
 * Purpose: THE rule that blocks a unit's facility bookings for overdue rent (Step 40, requirement #11), pure and unit-tested
 *          (arrears-restriction.spec.ts). Settings key "rent": restrictOnArrears, restrictAfterDays, restrictMinAmount.
 *          Counted: installments that are overdue (arrears-rules.ts, after the grace days) AND more than N days past their
 *          due date. Restricted when their unpaid balances add up to at least the minimum amount.
 *          The rows are those of the unit's ACTIVE lease and of the leases it renews (a renewal doesn't wipe the debt).
 *          The reason never holds an amount: every resident of the unit sees it.
 */
import { arrearsInfo, balanceCents } from "./arrears-rules.js";
import { toCents } from "./money.js";

export const ARREARS_REASON = "Rent overdue — please contact the management office";

export type ArrearsRestrictionSetting = { graceDays: number; restrictOnArrears: boolean; restrictAfterDays: number; restrictMinAmount: number };
type Amount = number | { toString(): string };
export type RentRow = { status: string; dueDate: string; amount: Amount; paidAmount: Amount; waivedAmount: Amount };

export function isRestrictedForArrears(rows: RentRow[], today: string, setting: ArrearsRestrictionSetting): boolean {
    if (!setting.restrictOnArrears) return false;
    let cents = 0;
    for (const r of rows) {
        const { overdue, daysLate } = arrearsInfo(r, today, setting.graceDays);
        if (overdue && daysLate > setting.restrictAfterDays) cents += balanceCents(r);
    }
    return cents > 0 && cents >= toCents(setting.restrictMinAmount);
}
