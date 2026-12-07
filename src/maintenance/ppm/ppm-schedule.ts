/**
 * File: src/maintenance/ppm/ppm-schedule.ts
 * Purpose: Due-date maths of a PPM plan (pure functions, no database). ⚠ Same file on the front end:
 *          features/maintenance/ppm/schedule.ts (form preview) — change both together.
 *          Due dates are ANCHORED to the start date: occurrence k = startDate + k × interval, so they never
 *          drift. Months that are too short use their last day (monthly from 31 Jan → 28/29 Feb, 31 Mar, 30 Apr);
 *          yearly from 29 Feb → 28 Feb in normal years, 29 Feb in leap years.
 *          Dates are UTC midnight Date objects (same as Prisma @db.Date).
 */

export type FrequencyUnit = "DAY" | "WEEK" | "MONTH" | "YEAR";

// What the maths needs from a plan
export type Schedule = {
    frequencyUnit: FrequencyUnit;
    interval: number; // every N units (≥ 1)
    startDate: Date; // occurrence 0
};

const DAY_MS = 86_400_000;

// "2026-03-01" → Date (UTC midnight)
export const parseDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

// Date → "2026-03-01"
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);

// Date + n days
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY_MS);

// Whole days from a to b (b − a)
export const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / DAY_MS);

// Last day of a month (month 0–11); Date.UTC handles leap years (2028 yes, 2100 no)
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

// start + n months, keeping the start's day of the month when it exists, else the month's last day
function addMonthsAnchored(start: Date, n: number): Date {
    const total = start.getUTCFullYear() * 12 + start.getUTCMonth() + n;
    const year = Math.floor(total / 12);
    const month = total % 12;
    return new Date(Date.UTC(year, month, Math.min(start.getUTCDate(), daysInMonth(year, month))));
}

// Length of one step in days (DAY / WEEK) or in months (MONTH / YEAR)
const stepDays = (s: Schedule) => (s.frequencyUnit === "DAY" ? s.interval : s.interval * 7);
const stepMonths = (s: Schedule) => (s.frequencyUnit === "MONTH" ? s.interval : s.interval * 12);
const byDays = (s: Schedule) => s.frequencyUnit === "DAY" || s.frequencyUnit === "WEEK";

// The k-th due date (k = 0 → start date)
export function occurrence(s: Schedule, k: number): Date {
    return byDays(s) ? addDays(s.startDate, k * stepDays(s)) : addMonthsAnchored(s.startDate, k * stepMonths(s));
}

// Index of the first due date on or after "date" (0 when the date is before the start)
export function indexOnOrAfter(s: Schedule, date: Date): number {
    if (date <= s.startDate) return 0;
    if (byDays(s)) return Math.ceil(daysBetween(s.startDate, date) / stepDays(s));

    // Months: start from an estimate, then step to the exact index (clamped month ends make it uneven)
    const months = (date.getUTCFullYear() - s.startDate.getUTCFullYear()) * 12 + date.getUTCMonth() - s.startDate.getUTCMonth();
    let k = Math.max(0, Math.floor(months / stepMonths(s)));
    while (occurrence(s, k) < date) k++;
    while (k > 0 && occurrence(s, k - 1) >= date) k--;
    return k;
}

// First due date on or after "date"
export const firstOnOrAfter = (s: Schedule, date: Date) => occurrence(s, indexOnOrAfter(s, date));

// The next n due dates from "from" (form preview, plan detail)
export function upcoming(s: Schedule, from: Date, n: number, endDate?: Date | null): Date[] {
    const k = indexOnOrAfter(s, from);
    return Array.from({ length: n }, (_, i) => occurrence(s, k + i)).filter((d) => !endDate || d <= endDate);
}

// Shortest possible gap between two due dates, in days (a month can be 28 days, a year 365).
// "Create N days before" must be shorter than this, or one plan would stack several work orders.
export function minPeriodDays(unit: FrequencyUnit, interval: number): number {
    if (unit === "DAY") return interval;
    if (unit === "WEEK") return interval * 7;
    if (unit === "MONTH") return interval * 28;
    return interval * 365;
}

// Allowed "every N" range per unit
export const INTERVAL_MAX: Record<FrequencyUnit, number> = { DAY: 365, WEEK: 52, MONTH: 24, YEAR: 5 };

// Readable frequency: "Daily", "Quarterly", "Every 2 weeks"
export function frequencyLabel(unit: FrequencyUnit, interval: number): string {
    if (interval === 1) return { DAY: "Daily", WEEK: "Weekly", MONTH: "Monthly", YEAR: "Yearly" }[unit];
    if (unit === "MONTH" && interval === 3) return "Quarterly";
    if (unit === "MONTH" && interval === 6) return "Every 6 months";
    return `Every ${interval} ${{ DAY: "days", WEEK: "weeks", MONTH: "months", YEAR: "years" }[unit]}`;
}
