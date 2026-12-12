/**
 * File: src/maintenance/dlp-periods/dlp-rules.ts
 * Purpose: DLP (Defect Liability Period) rules — the ONE copy (Maintenance module, pure, unit-tested in dlp-rules.spec.ts),
 *          like asset-rules.ts. The API sends the result with every period; the front end only shows it.
 *          - dlpInfo(): days left, state (upcoming / active / ending / ended / closed) and the alert
 *            "ending" (ACTIVE, ≤ DLP_ENDING_SOON_DAYS left — plan the end-of-DLP inspection) or
 *            "ended" (still ACTIVE after its end date — close it once its defects are done)
 *          - coversPlace(): a period covers the whole building when no levels / units were chosen,
 *            else the chosen levels (every unit on them) and the chosen units
 *          - defaultEndDate(): handover + N months (setting "defects".defaultDlpMonths, default 12)
 *          Dates are plain dates (UTC midnight, like @db.Date / SettingsService.companyToday).
 */

// Days before the end date that count as "ending soon"
export const DLP_ENDING_SOON_DAYS = 60;

export type DlpState = "upcoming" | "active" | "ending" | "ended" | "closed";
export type DlpAlert = "ending" | "ended" | null;

const DAY_MS = 24 * 60 * 60 * 1000;

// Whole days from a to b (b − a)
export const daysFrom = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / DAY_MS);

// State of one period on "today" (company time zone)
export function dlpInfo(period: { handoverDate: Date; endDate: Date; status: string }, today: Date) {
    const daysLeft = daysFrom(today, period.endDate);
    if (period.status === "CLOSED") return { daysLeft: null, dlpState: "closed" as DlpState, dlpAlert: null as DlpAlert };

    const dlpState: DlpState =
        today.getTime() < period.handoverDate.getTime() ? "upcoming" : daysLeft < 0 ? "ended" : daysLeft <= DLP_ENDING_SOON_DAYS ? "ending" : "active";
    const dlpAlert: DlpAlert = dlpState === "ending" || dlpState === "ended" ? dlpState : null;
    return { daysLeft, dlpState, dlpAlert };
}

// What a period covers (ids of the chosen levels / units; both empty = the whole building)
export type Coverage = { buildingId: string; levelIds: string[]; unitIds: string[] };
export type PlaceRef = { buildingId: string; levelId?: string | null; unitId?: string | null };

// Is this place inside the period's coverage?
export function coversPlace(period: Coverage, place: PlaceRef): boolean {
    if (period.buildingId !== place.buildingId) return false;
    if (!period.levelIds.length && !period.unitIds.length) return true; // the whole building (incl. common areas)
    if (place.levelId && period.levelIds.includes(place.levelId)) return true; // every unit on a chosen level
    return !!place.unitId && period.unitIds.includes(place.unitId);
}

// Last day of a month (month 0–11)
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

// handover + n months, same day of the month (31 Jan + 1 month → 28 / 29 Feb)
export function defaultEndDate(handover: Date, months: number): Date {
    const total = handover.getUTCFullYear() * 12 + handover.getUTCMonth() + months;
    const year = Math.floor(total / 12);
    const month = total % 12;
    return new Date(Date.UTC(year, month, Math.min(handover.getUTCDate(), daysInMonth(year, month))));
}

// "12 Oct 2026" — same style as the front end's formatDate (messages are shown as they are)
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dayText = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
