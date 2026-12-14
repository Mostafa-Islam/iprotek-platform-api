/**
 * File: src/leasing/rent/arrears-rules.ts
 * Purpose: THE installment status, balance and arrears rules (Step 39), pure and unit-tested (arrears-rules.spec.ts):
 *          - balance = amount − paid − waived (a CANCELLED installment owes nothing)
 *          - installmentStatus(): DUE / PART_PAID / PAID / WAIVED from the amounts (CANCELLED is set by the lease's end)
 *          - overdue: still to pay AND due date + grace days (setting "rent") < company today — the last grace day is not late
 *          - aging by days since the DUE date: 0–30, 31–60, 61–90, over 90
 *          - arrearsDueDates(): the same rule as a due-date range for the database, so lists, dashboard and reports agree
 *          Step 40 (facility block for defaulters) will use it too.
 */
import { addDaysIso, daysBetween } from "../contracts/lease-rules.js";
import { fromCents, toCents } from "./money.js";

export const INSTALLMENT_STATUSES = ["DUE", "PART_PAID", "PAID", "WAIVED", "CANCELLED"] as const;
export type InstallmentStatus = (typeof INSTALLMENT_STATUSES)[number];

// Still (partly) to pay
export const OPEN_INSTALLMENT_STATUSES: InstallmentStatus[] = ["DUE", "PART_PAID"];

type Amounts = { amount: number | { toString(): string }; paidAmount: number | { toString(): string }; waivedAmount: number | { toString(): string } };

export const balanceCents = (i: Amounts & { status?: string }) => (i.status === "CANCELLED" ? 0 : toCents(i.amount) - toCents(i.paidAmount) - toCents(i.waivedAmount));
export const balanceOf = (i: Amounts & { status?: string }) => fromCents(balanceCents(i));

// The status the amounts say (not for CANCELLED ones)
export function installmentStatus(i: Amounts): InstallmentStatus {
    if (balanceCents(i) > 0) return toCents(i.paidAmount) > 0 ? "PART_PAID" : "DUE";
    return toCents(i.waivedAmount) > 0 ? "WAIVED" : "PAID";
}

// ---------- Overdue + aging ----------

export const AGING_BUCKETS = ["0-30", "31-60", "61-90", "over-90"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];
export const AGING_LABEL: Record<AgingBucket, string> = { "0-30": "0–30 days", "31-60": "31–60 days", "61-90": "61–90 days", "over-90": "Over 90 days" };

export const agingBucket = (daysLate: number): AgingBucket => (daysLate <= 30 ? "0-30" : daysLate <= 60 ? "31-60" : daysLate <= 90 ? "61-90" : "over-90");

export type ArrearsInfo = { overdue: boolean; daysLate: number; bucket: AgingBucket | null };

// THE arrears rule
export function arrearsInfo(i: { status: string; dueDate: string }, today: string, graceDays: number): ArrearsInfo {
    const open = (OPEN_INSTALLMENT_STATUSES as string[]).includes(i.status);
    const daysLate = daysBetween(i.dueDate, today);
    if (!open || addDaysIso(i.dueDate, graceDays) >= today) return { overdue: false, daysLate: 0, bucket: null };
    return { overdue: true, daysLate, bucket: agingBucket(daysLate) };
}

// The same rule as due dates: overdue = due before "before"; a bucket also limits how old (from = oldest day included)
export function arrearsDueDates(today: string, graceDays: number, bucket?: AgingBucket): { from: string | null; before: string } {
    const latest = addDaysIso(today, -graceDays); // due BEFORE this day
    if (!bucket) return { from: null, before: latest };
    const range: Record<AgingBucket, [number | null, number]> = { "0-30": [30, 0], "31-60": [60, 31], "61-90": [90, 61], "over-90": [null, 91] };
    const [oldest, newest] = range[bucket];
    const before = addDaysIso(today, -newest + 1); // due on or before today − newest
    return { from: oldest === null ? null : addDaysIso(today, -oldest), before: before < latest ? before : latest };
}
