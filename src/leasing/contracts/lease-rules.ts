/**
 * File: src/leasing/contracts/lease-rules.ts
 * Purpose: THE leasing rules (Step 38), pure and unit-tested (lease-rules.spec.ts) — like asset-rules.ts / dlp-rules.ts:
 *          - term dates: termEndDate (start + N months − 1 day; short months → last day)
 *          - overlap: findOverlap — two holders of the same unit(s) for overlapping dates (both days included);
 *            no units = the whole building (management agreements), which overlaps any unit of it
 *          - expiry: expiryInfo — days left, band ≤ 90 / 60 / 30, "ended — not renewed", "renewal signed" (no alert),
 *            "starts in N days" for a signed lease. The API sends it with every contract; the front end has no expiry rule.
 *          - approval: needsApproval (settings mode) and the four-eyes rule
 *          - activation: activationProblem — on or after the start date (company today); move-in between start and today
 *          Dates are plain "YYYY-MM-DD" strings in the company time zone (they compare correctly as strings).
 */
import type { ContractStatus } from "../../generated/prisma/client.js";

// ---------- Dates ----------

const DAY_MS = 86_400_000;
const utc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Whole days from a to b ("2026-01-01" → "2026-01-31" = 30); negative when b is earlier
export const daysBetween = (a: string, b: string) => Math.round((utc(b) - utc(a)) / DAY_MS);

export const addDaysIso = (date: string, days: number) => iso(utc(date) + days * DAY_MS);

// Same day N months later; a day that doesn't exist → the last day of that month (31 Jan + 1 month = 28 / 29 Feb)
export function addMonthsIso(date: string, months: number): string {
    const y = Number(date.slice(0, 4));
    const m = Number(date.slice(5, 7)) - 1 + months;
    const d = Number(date.slice(8, 10));
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return iso(Date.UTC(y, m, Math.min(d, lastDay)));
}

// Last day of a term of N months: 2026-01-01 + 12 months → 2026-12-31 (the end date is included)
export const termEndDate = (start: string, months: number) => addDaysIso(addMonthsIso(start, months), -1);

// The term in whole months when start → end is exactly N months (renewals keep the same length), else null
export function termMonthsOf(start: string, end: string): number | null {
    for (let m = 1; m <= 120; m++) if (termEndDate(start, m) === end) return m;
    return null;
}

// ---------- Overlap ----------

// Something that holds units for a period: a contract (DRAFT / SIGNED / ACTIVE) or an offer waiting / approved / accepted.
// unitIds empty = the whole building (management agreements).
export type Holding = { code: string; startDate: string; endDate: string; unitIds: string[] };

// Both periods include their first and last day
export const datesOverlap = (a: { startDate: string; endDate: string }, b: { startDate: string; endDate: string }) =>
    a.startDate <= b.endDate && b.startDate <= a.endDate;

// Same units? The whole building shares every unit
export const sharesUnits = (a: string[], b: string[]) => a.length === 0 || b.length === 0 || a.some((id) => b.includes(id));

// The first holder that clashes with "wanted" (same units, overlapping dates), or null
export function findOverlap(wanted: Omit<Holding, "code">, others: Holding[]): Holding | null {
    return others.find((o) => sharesUnits(wanted.unitIds, o.unitIds) && datesOverlap(wanted, o)) ?? null;
}

// The period a contract really holds: a notice moves its end earlier (the planned end date)
export const holdingEnd = (c: { endDate: string; plannedEndDate?: string | null }) =>
    c.plannedEndDate && c.plannedEndDate < c.endDate ? c.plannedEndDate : c.endDate;

// ---------- Expiry ----------

// Alert bands (days before the end): the list filter ?expiring=90|60|30 means "ends within N days"
export const EXPIRY_BANDS = [30, 60, 90] as const;
export type ExpiryBand = (typeof EXPIRY_BANDS)[number];
export const MAX_EXPIRY_DAYS = 90;

export type ExpiryState =
    | "none" // not active (draft, cancelled, ended…)
    | "not-started" // signed, starts later
    | "active" // active, more than 90 days left
    | "expiring" // active, ends within 90 days
    | "renewal-signed" // active, its renewal is signed → no alert
    | "ended"; // active, but the end date has passed (not renewed / not closed yet)

export type ExpiryInfo = {
    state: ExpiryState;
    daysLeft: number | null; // to the (planned) end, active contracts only
    band: ExpiryBand | null; // the tightest band it is in (30 / 60 / 90)
    alert: "expiring" | "ended" | null; // what the dashboard / badges show
    startsIn: number | null; // signed contracts: days until the start date (0 = today or passed)
};

// THE expiry rule. renewalStatus = the status of its renewal contract (if any)
export function expiryInfo(
    c: { status: ContractStatus; startDate: string; endDate: string; plannedEndDate?: string | null; renewalStatus?: ContractStatus | null },
    today: string,
): ExpiryInfo {
    const none: ExpiryInfo = { state: "none", daysLeft: null, band: null, alert: null, startsIn: null };
    if (c.status === "SIGNED") return { ...none, state: "not-started", startsIn: Math.max(0, daysBetween(today, c.startDate)) };
    if (c.status !== "ACTIVE") return none;

    const daysLeft = daysBetween(today, holdingEnd(c));
    if (c.renewalStatus === "SIGNED") return { ...none, state: "renewal-signed", daysLeft };
    if (daysLeft < 0) return { ...none, state: "ended", daysLeft, alert: "ended" };
    const band = EXPIRY_BANDS.find((b) => daysLeft <= b) ?? null;
    if (band) return { ...none, state: "expiring", daysLeft, band, alert: "expiring" };
    return { ...none, state: "active", daysLeft };
}

// ---------- Approval ----------

export type OfferApprovalMode = "ALWAYS" | "BELOW_ASKING" | "NEVER";

// Does a submitted offer need an approver? BELOW_ASKING: rent under the asking rent, free months, or no asking rent set
export function needsApproval(mode: OfferApprovalMode, offer: { monthlyRent: number; askingRent: number | null; freeMonths: number }): boolean {
    if (mode === "ALWAYS") return true;
    if (mode === "NEVER") return false;
    return offer.askingRent === null || offer.monthlyRent < offer.askingRent || offer.freeMonths > 0;
}

// Four-eyes: whoever submitted the offer may not approve it (when the setting is on)
export const fourEyesProblem = (fourEyes: boolean, submittedById: string | null, approverId: string) =>
    fourEyes && submittedById === approverId ? "You submitted this offer — another approver must approve it" : null;

// ---------- Terms ----------

// End after start; term at most 10 years
export function termProblem(startDate: string, endDate: string): string | null {
    if (endDate <= startDate) return "The end date must be after the start date";
    if (endDate > termEndDate(startDate, 120)) return "A contract can be at most 10 years long";
    return null;
}

// Free months must leave rent to pay
export function freeMonthsProblem(freeMonths: number, startDate: string, endDate: string): string | null {
    if (freeMonths <= 0) return null;
    return addMonthsIso(startDate, freeMonths) > endDate ? "The rent-free months can't cover the whole term" : null;
}

// ---------- Activation ----------

// A signed contract becomes ACTIVE only on or after its start date (company today); the move-in day is between the
// start date and today (core never takes a future move-in) and before the end date
export function activationProblem(c: { startDate: string; endDate: string }, today: string, moveInDate: string): string | null {
    if (today < c.startDate) {
        const n = daysBetween(today, c.startDate);
        return `This contract starts on ${c.startDate} (in ${n} day${n === 1 ? "" : "s"}) — activate it on or after that day`;
    }
    if (moveInDate < c.startDate) return `The move-in date can't be before the start date (${c.startDate})`;
    if (moveInDate > today) return "The move-in date can't be in the future";
    if (moveInDate > c.endDate) return `The move-in date can't be after the end date (${c.endDate})`;
    return null;
}

// A notice: given today or earlier; the planned end after the notice day and not after the contract's end date
export function noticeProblem(noticeGivenOn: string, plannedEndDate: string, today: string, c: { endDate: string }): string | null {
    if (noticeGivenOn > today) return "The notice date can't be in the future";
    if (plannedEndDate <= noticeGivenOn) return "The planned end date must be after the notice date";
    if (plannedEndDate > c.endDate) return `The planned end date can't be after the contract's end date (${c.endDate}) — renew it instead`;
    return null;
}

// The end of an active contract (terminate / close as expired): not in the future, not before it started
export function endDateProblem(endedOn: string, today: string, activatedOn: string | null, mode: "terminate" | "expire", contractEnd: string): string | null {
    if (mode === "expire" && today <= contractEnd) return `This contract runs until ${contractEnd} — terminate it instead`;
    if (endedOn > today) return "The end date can't be in the future — give notice now and terminate on the day";
    if (activatedOn && endedOn < activatedOn) return `The end date can't be before the move-in / start date (${activatedOn})`;
    return null;
}
