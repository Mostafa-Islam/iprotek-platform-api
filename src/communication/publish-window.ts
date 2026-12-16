/**
 * File: src/communication/publish-window.ts
 * Purpose: THE "when" rules of announcements and newsletters (Step 42), pure and unit-tested (publish-window.spec.ts).
 *          - announcementState(): what is stored (DRAFT / PUBLISHED / ARCHIVED) + the dates → what it is today (company time zone):
 *            SCHEDULED before its first day, EXPIRED after its last day (included); no last day = shown until it is archived
 *          - residents see an announcement only while it is PUBLISHED by this rule
 *          - dueAction(): what the newsletter job does with a scheduled one — more than a day late (the server or the module was
 *            off) = MISSED: it goes back to draft instead of surprising people with old news
 *          Dates are "YYYY-MM-DD" texts: they compare like dates.
 */
export type StoredStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";
export type AnnouncementState = "DRAFT" | "SCHEDULED" | "PUBLISHED" | "EXPIRED" | "ARCHIVED";

export function announcementState(a: { status: StoredStatus; startsOn: string; endsOn: string | null }, today: string): AnnouncementState {
    if (a.status !== "PUBLISHED") return a.status;
    if (a.startsOn > today) return "SCHEDULED";
    return a.endsOn !== null && a.endsOn < today ? "EXPIRED" : "PUBLISHED";
}

// null = the dates are fine for publishing today
export function publishProblem(a: { startsOn: string; endsOn: string | null }, today: string): string | null {
    if (a.endsOn !== null && a.endsOn < a.startsOn) return "The end date must be on or after the start date";
    return a.endsOn !== null && a.endsOn < today ? "The end date has passed — change it first" : null;
}

// Pinned first, then important, then the newest
type Sortable = { pinned: boolean; priority: "NORMAL" | "IMPORTANT"; startsOn: string; createdAt: Date };
export const byImportance = (a: Sortable, b: Sortable) =>
    Number(b.pinned) - Number(a.pinned) ||
    Number(b.priority === "IMPORTANT") - Number(a.priority === "IMPORTANT") ||
    b.startsOn.localeCompare(a.startsOn) ||
    b.createdAt.getTime() - a.createdAt.getTime();

// ---------- Scheduled newsletters ----------

const HOUR_MS = 3_600_000;
export const MISSED_AFTER_HOURS = 24;
export const MAX_SCHEDULE_DAYS = 365;

export function scheduleProblem(at: Date, now: Date): string | null {
    if (at.getTime() <= now.getTime()) return "Choose a time in the future";
    return at.getTime() > now.getTime() + MAX_SCHEDULE_DAYS * 24 * HOUR_MS ? "Choose a time within a year" : null;
}

export function dueAction(scheduledFor: Date, now: Date): "WAIT" | "SEND" | "MISSED" {
    const late = now.getTime() - scheduledFor.getTime();
    if (late < 0) return "WAIT";
    return late > MISSED_AFTER_HOURS * HOUR_MS ? "MISSED" : "SEND";
}
