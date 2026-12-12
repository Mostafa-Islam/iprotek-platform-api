/**
 * File: src/maintenance/defects/defect-rules.ts
 * Purpose: THE defect rules (Step 36, pure, unit-tested in defect-rules.spec.ts):
 *          - eligibility(): eligible = an ACTIVE DLP period covers the place AND the reported date is between its
 *            handover date and its end date (both days included). Returns the reason in words and the matching
 *            periods (more than one → the office picks one). The office confirms or overrides it (reason, audited).
 *          - isDefectOverdue(): with the contractor (SENT / INSPECTED / REOPENED) and the target date before
 *            the company's today. RECTIFIED is never overdue (it waits for us, not the contractor).
 *          - defaultTargetDate(): from + the severity's target days (setting "defects").
 *          - OVERRIDE_REASON_MIN: characters an override reason needs.
 *          Dates are plain dates (UTC midnight).
 */
import type { DefectSeverity, DefectStatus } from "../../generated/prisma/client.js";
import { coversPlace, dayText, type Coverage, type PlaceRef } from "../dlp-periods/dlp-rules.js";
import { CONTRACTOR_STATUSES } from "./defect-status.js";

// An override (decision ≠ rule) or a "not liable" outcome needs a real reason
export const OVERRIDE_REASON_MIN = 10;

// A period as the rule needs it (read by the service with its levels / units / vendor)
export type PeriodCandidate = Coverage & {
    id: string;
    code: string;
    vendorId: string;
    vendorName: string;
    handoverDate: Date;
    endDate: Date;
    status: string; // ACTIVE | CLOSED
};

export type EligibilityResult = {
    eligible: boolean;
    reason: string; // shown as it is ("Covered by DLP-0001 (Al Jazeera Contracting) until 31 Dec 2026")
    periods: PeriodCandidate[]; // eligible: the periods it can be claimed under (≥ 1)
};

// The rule
export function eligibility(place: PlaceRef, reportedOn: Date, periods: PeriodCandidate[]): EligibilityResult {
    const covering = periods.filter((p) => coversPlace(p, place));
    if (!covering.length) return { eligible: false, reason: "No DLP period covers this place", periods: [] };

    const active = covering.filter((p) => p.status === "ACTIVE");
    if (!active.length) return { eligible: false, reason: `The DLP period covering this place is closed (${covering.map((p) => p.code).join(", ")})`, periods: [] };

    const t = reportedOn.getTime();
    const inDates = active.filter((p) => p.handoverDate.getTime() <= t && t <= p.endDate.getTime());
    if (inDates.length) {
        const first = inDates[0];
        const more = inDates.length > 1 ? ` (and ${inDates.length - 1} more period(s) — choose one)` : "";
        return { eligible: true, reason: `Covered by ${first.code} (${first.vendorName}) until ${dayText(first.endDate)}${more}`, periods: inDates };
    }

    // Outside the dates: say which side (the latest period that ended, else the earliest that starts later)
    const ended = active.filter((p) => p.endDate.getTime() < t).sort((a, b) => b.endDate.getTime() - a.endDate.getTime());
    if (ended.length) return { eligible: false, reason: `Reported after the DLP ended on ${dayText(ended[0].endDate)} (${ended[0].code})`, periods: [] };
    const later = [...active].sort((a, b) => a.handoverDate.getTime() - b.handoverDate.getTime())[0];
    return { eligible: false, reason: `Reported before the handover on ${dayText(later.handoverDate)} (${later.code})`, periods: [] };
}

// Overdue = with the contractor and past the target date (company today)
export function isDefectOverdue(status: DefectStatus, targetDate: Date | null, today: Date): boolean {
    return !!targetDate && CONTRACTOR_STATUSES.includes(status) && targetDate.getTime() < today.getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Target fix date by severity (setting "defects".targetDays), counted from "from" (the day it is sent)
export function defaultTargetDate(from: Date, severity: DefectSeverity, targetDays: Record<DefectSeverity, number>): Date {
    return new Date(from.getTime() + targetDays[severity] * DAY_MS);
}
