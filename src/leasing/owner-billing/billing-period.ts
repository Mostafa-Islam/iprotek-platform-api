/**
 * File: src/leasing/owner-billing/billing-period.ts
 * Purpose: The billing periods of a management agreement (Step 40), pure and unit-tested (owner-billing.spec.ts). Periods are
 *          CALENDAR months / quarters / half-years / years (the agreement's payment frequency), clipped to the agreement's
 *          dates — so "invoices for October" means the same days for every owner.
 *          - billingPeriod(agreement, month): the period that ENDS in that month ("2026-09" → Q3 of a quarterly agreement)
 *          - lastFinishedPeriod(): the newest period that is over (only finished periods are invoiced)
 *          - coveredShare(): how much of the calendar period the agreement covers (a FIXED fee is pro-rated by days)
 */
import { addDaysIso, addMonthsIso, daysBetween } from "../contracts/lease-rules.js";
import { MONTHS_PER_PERIOD, type RentFrequency } from "../rent/rent-schedule.js";

export type AgreementDates = { startDate: string; endDate: string; frequency: RentFrequency }; // endDate = the real end when it ended early
export type Period = { start: string; end: string }; // both days included

// The whole calendar period a day is in: 2026-08-10, QUARTERLY → 2026-07-01 … 2026-09-30
export function calendarPeriod(date: string, frequency: RentFrequency): Period {
    const step = MONTHS_PER_PERIOD[frequency];
    const month = Number(date.slice(5, 7)) - 1;
    const start = `${date.slice(0, 4)}-${String(month - (month % step) + 1).padStart(2, "0")}-01`;
    return { start, end: addDaysIso(addMonthsIso(start, step), -1) };
}

// The part of the period around "date" that the agreement covers, or null
export function periodAround(a: AgreementDates, date: string): Period | null {
    const p = calendarPeriod(date, a.frequency);
    const start = p.start < a.startDate ? a.startDate : p.start;
    const end = p.end > a.endDate ? a.endDate : p.end;
    return start <= end ? { start, end } : null;
}

// The period to invoice for "YYYY-MM": the one whose last (covered) day is in that month, or null
export function billingPeriod(a: AgreementDates, month: string): Period | null {
    const p = periodAround(a, `${month}-01`);
    return p && p.end.slice(0, 7) === month ? p : null;
}

// Over = its last day has passed (company today)
export const isFinished = (p: Period, today: string) => p.end < today;

// The newest finished period (null: the first one is still running)
export function lastFinishedPeriod(a: AgreementDates, today: string): Period | null {
    const last = a.endDate < today ? a.endDate : addDaysIso(today, -1);
    if (last < a.startDate) return null;
    const p = periodAround(a, last);
    if (p && isFinished(p, today)) return p;
    // Still running → the one before
    const before = addDaysIso(calendarPeriod(last, a.frequency).start, -1);
    return before < a.startDate ? null : periodAround(a, before);
}

export function coveredShare(p: Period, frequency: RentFrequency): { days: number; of: number } {
    const full = calendarPeriod(p.start, frequency);
    return { days: daysBetween(p.start, p.end) + 1, of: daysBetween(full.start, full.end) + 1 };
}
