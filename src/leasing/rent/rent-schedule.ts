/**
 * File: src/leasing/rent/rent-schedule.ts
 * Purpose: THE rent schedule rule (Step 39), pure and unit-tested (rent-schedule.spec.ts):
 *          - the payment FREQUENCY sets the installments (monthly 1, quarterly 3, half-yearly 6, yearly 12 months), due in
 *            advance on the first day of each period; periods are counted from the lease's start date (no drift: a lease from
 *            31 Jan is due 28 Feb, then 31 Mar)
 *          - rent-free months at the start have no installment
 *          - amount = whole months × rent + a last part-month pro-rated by days (days used ÷ days of that month of the lease)
 *          - the number of post-dated CHEQUES doesn't change the installments: suggestCheques() only fills the
 *            "Receive cheques" form (fewer cheques than installments → each covers several, linked to the first)
 *          Used by the activation, "Generate schedule" and the preview of a signed lease.
 */
import { addDaysIso, addMonthsIso, daysBetween } from "../contracts/lease-rules.js";
import { fromCents, sumMoney, toCents } from "./money.js";

export type RentFrequency = "MONTHLY" | "QUARTERLY" | "HALF_YEARLY" | "YEARLY";
export const MONTHS_PER_PERIOD: Record<RentFrequency, number> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 };

export type ScheduleTerms = { startDate: string; endDate: string; monthlyRent: number; paymentFrequency: RentFrequency; freeMonths: number };
export type ScheduleRow = { number: number; periodStart: string; periodEnd: string; dueDate: string; amount: number };

export function rentSchedule(t: ScheduleTerms): ScheduleRow[] {
    const rent = toCents(t.monthlyRent);
    if (rent <= 0) return []; // nothing to pay
    const step = MONTHS_PER_PERIOD[t.paymentFrequency];
    const monthStart = (m: number) => addMonthsIso(t.startDate, m);
    const monthEnd = (m: number) => addDaysIso(monthStart(m + 1), -1);

    const rows: ScheduleRow[] = [];
    for (let m = t.freeMonths; monthStart(m) <= t.endDate; m += step) {
        let cents = 0;
        for (let i = m; i < m + step && monthStart(i) <= t.endDate; i++) {
            const start = monthStart(i);
            const end = monthEnd(i);
            // A whole month, or the last part-month by days (both days included)
            cents += end <= t.endDate ? rent : Math.round((rent * (daysBetween(start, t.endDate) + 1)) / (daysBetween(start, end) + 1));
        }
        const periodStart = monthStart(m);
        const fullEnd = monthEnd(m + step - 1);
        rows.push({ number: rows.length + 1, periodStart, periodEnd: fullEnd < t.endDate ? fullEnd : t.endDate, dueDate: periodStart, amount: fromCents(cents) });
    }
    return rows;
}

// ---------- Cheques ----------

export type ChequeSuggestion = { installmentNumber: number; amount: number; chequeDate: string };

// Rows for the "Receive cheques" form. open = installments still to pay without a cheque; agreed = cheques in the contract;
// received = live cheques already taken. First delivery with fewer cheques than installments → consecutive installments
// share one cheque (12 monthly installments, 4 cheques → 4 cheques of 3 months).
export function suggestCheques(open: { number: number; dueDate: string; balance: number }[], agreed: number, received: number): ChequeSuggestion[] {
    const left = agreed - received;
    if (left <= 0 || !open.length) return [];
    if (received > 0 || left >= open.length) return open.slice(0, left).map((i) => ({ installmentNumber: i.number, amount: i.balance, chequeDate: i.dueDate }));
    // Split into "left" groups as equal as possible, bigger groups first
    const base = Math.floor(open.length / left);
    const extra = open.length % left;
    const out: ChequeSuggestion[] = [];
    let at = 0;
    for (let g = 0; g < left; g++) {
        const group = open.slice(at, (at += base + (g < extra ? 1 : 0)));
        out.push({ installmentNumber: group[0].number, amount: sumMoney(group.map((i) => i.balance)), chequeDate: group[0].dueDate });
    }
    return out;
}
