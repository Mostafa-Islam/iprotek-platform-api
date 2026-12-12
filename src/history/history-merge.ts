/**
 * File: src/history/history-merge.ts
 * Purpose: Pure rules of the unit / building history (CORE, unit-tested in history-merge.spec.ts):
 *          - mergeHistory(): every source's events in ONE list, newest first (ties: by id, so the order never jumps),
 *            cut at the limit (truncated = there is more → "narrow the period"), the summary cards put together
 *          - resolvePeriod(): the period filter — default the last 12 months up to today, at most 5 years
 *          Dates are plain "YYYY-MM-DD" strings in the company time zone.
 */
import { EMPTY_SUMMARY, type HistoryEvent, type HistorySourceResult, type HistorySummary } from "./history.types.js";

// Longest period of one history request
export const MAX_HISTORY_YEARS = 5;

// The merged answer of all sources
export type MergedHistory = { events: HistoryEvent[]; total: number; truncated: boolean; summary: HistorySummary };

// Newest first; same instant → by id (descending), so two calls always give the same order
export function compareEvents(a: HistoryEvent, b: HistoryEvent): number {
    if (a.at !== b.at) return a.at < b.at ? 1 : -1;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

// Sources → one list (at most `limit` events) + the summary. A source that had more than it returned (`more`)
// also marks the answer as truncated, even when the merged list is shorter than the limit.
export function mergeHistory(results: HistorySourceResult[], limit: number): MergedHistory {
    const all = results.flatMap((r) => r.events).sort(compareEvents);
    const summary: HistorySummary = { ...EMPTY_SUMMARY };
    for (const r of results) {
        for (const [key, value] of Object.entries(r.summary ?? {}) as [keyof HistorySummary, HistorySummary[keyof HistorySummary]][]) {
            if (value !== undefined) (summary as Record<string, unknown>)[key] = value;
        }
    }
    const events = all.slice(0, limit);
    return { events, total: events.length, truncated: all.length > limit || results.some((r) => r.more), summary };
}

// "YYYY-MM-DD" − n years (29 Feb → 1 Mar in a normal year, like Date does)
function minusYears(date: string, years: number): string {
    const d = new Date(`${date}T00:00:00.000Z`);
    d.setUTCFullYear(d.getUTCFullYear() - years);
    return d.toISOString().slice(0, 10);
}

// "YYYY-MM-DD" + n days
function plusDays(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

// The period of a request: "to" defaults to today, "from" to one year before "to" (+1 day = the last 12 months).
// Returns the problem text for a 400 when the dates don't fit.
export function resolvePeriod(from: string | undefined, to: string | undefined, today: string): { from: string; to: string } | { problem: string } {
    const end = to ?? today;
    const start = from ?? plusDays(minusYears(end, 1), 1);
    if (start > end) return { problem: "The end date must be on or after the start date" };
    if (start < plusDays(minusYears(end, MAX_HISTORY_YEARS), 1)) return { problem: `Choose a period of at most ${MAX_HISTORY_YEARS} years` };
    return { from: start, to: end };
}
