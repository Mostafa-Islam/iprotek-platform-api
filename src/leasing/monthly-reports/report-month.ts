/**
 * File: src/leasing/monthly-reports/report-month.ts
 * Purpose: THE rules of the monthly owner report (Step 41, #18), pure and unit-tested (report-month.spec.ts):
 *          - previousMonth(): the job reports the last finished month, from the company's chosen day on (isReportDay: a missed
 *            day is caught up later in the same month)
 *          - reportPeriod(): the calendar month, clipped to the agreement's dates; null = nothing to report
 *          - invoicePeriod(): the billing period that ends in the month (billing-period.ts). A quarterly agreement has one only
 *            in the last month of its quarter → the other months are reported without an invoice
 *          - reportState(): RUNNING (month not over) · HELD (its invoice is missing or still a draft) · READY
 *          - arrearsByUnit(): the overdue installments per lease, with THE arrears rule's numbers
 */
import { addDaysIso, addMonthsIso, daysBetween } from "../contracts/lease-rules.js";
import { billingPeriod, type AgreementDates, type Period } from "../owner-billing/billing-period.js";
import { ISSUED_STATUSES, type OwnerInvoiceStatus } from "../owner-billing/owner-invoice-status.js";
import { balanceCents } from "../rent/arrears-rules.js";
import { fromCents } from "../rent/money.js";

// ---------- Month ----------

// "2026-12-05" → "2026-11"
export const previousMonth = (today: string) => addMonthsIso(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
export const nextMonth = (month: string) => addMonthsIso(`${month}-01`, 1).slice(0, 7);

// First and last day of "YYYY-MM"
export const monthPeriod = (month: string): Period => ({ start: `${month}-01`, end: addDaysIso(`${nextMonth(month)}-01`, -1) });

export const isMonthOver = (month: string, today: string) => month < today.slice(0, 7);
export const isReportDay = (today: string, day: number) => Number(today.slice(8, 10)) >= day;

// ---------- Period ----------

export function reportPeriod(a: AgreementDates, month: string): Period | null {
    const { start, end } = monthPeriod(month);
    const from = start < a.startDate ? a.startDate : start;
    const to = end > a.endDate ? a.endDate : end;
    return from <= to ? { start: from, end: to } : null;
}

export const invoicePeriod = (a: AgreementDates, month: string): Period | null => billingPeriod(a, month);

// ---------- State ----------

export type ReportState = "RUNNING" | "HELD" | "READY";

// invoiceStatus = the live invoice of invoicePeriod() (null = none yet)
export function reportState(o: { monthOver: boolean; needsInvoice: boolean; invoiceStatus: OwnerInvoiceStatus | null }): ReportState {
    if (!o.monthOver) return "RUNNING";
    const issued = o.invoiceStatus !== null && ISSUED_STATUSES.includes(o.invoiceStatus);
    return o.needsInvoice && !issued ? "HELD" : "READY";
}

// ---------- Arrears ----------

type Amount = number | { toString(): string };
export type LateInstallment = { contractCode: string; unitNumber: string; tenantName: string; status: string; dueDate: string; amount: Amount; paidAmount: Amount; waivedAmount: Amount };
export type UnitArrears = { contractCode: string; unitNumber: string; tenantName: string; installments: number; oldestDue: string; daysLate: number; balance: number };

// rows = already overdue (arrearsWhere). One line per lease, the unit numbers in order
export function arrearsByUnit(rows: LateInstallment[], today: string): UnitArrears[] {
    const byLease = new Map<string, { row: LateInstallment; cents: number; count: number; oldest: string }>();
    for (const row of rows) {
        const line = byLease.get(row.contractCode) ?? { row, cents: 0, count: 0, oldest: row.dueDate };
        line.cents += balanceCents(row);
        line.count++;
        if (row.dueDate < line.oldest) line.oldest = row.dueDate;
        byLease.set(row.contractCode, line);
    }
    return [...byLease.values()]
        .map(({ row, cents, count, oldest }) => ({ contractCode: row.contractCode, unitNumber: row.unitNumber, tenantName: row.tenantName, installments: count, oldestDue: oldest, daysLate: daysBetween(oldest, today), balance: fromCents(cents) }))
        .sort((a, b) => a.unitNumber.localeCompare(b.unitNumber) || a.contractCode.localeCompare(b.contractCode));
}
