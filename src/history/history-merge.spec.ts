/**
 * File: src/history/history-merge.spec.ts
 * Purpose: Unit tests of the history merge (newest first, stable ties, the 1,000 cap, "more" from a source, summary
 *          put together) and of the period rule (default last 12 months, at most 5 years, end before start).
 */
import { compareEvents, mergeHistory, resolvePeriod } from "./history-merge.js";
import type { HistoryEvent } from "./history.types.js";

// A minimal event at an instant
const ev = (id: string, at: string): HistoryEvent => ({ id, type: "change", kind: "update", at, title: id });

describe("mergeHistory", () => {
    it("puts every source's events in one list, newest first", () => {
        const merged = mergeHistory(
            [
                { events: [ev("a", "2026-01-05T10:00:00.000Z"), ev("b", "2026-03-01T08:00:00.000Z")] },
                { events: [ev("c", "2026-02-10T09:00:00.000Z")] },
            ],
            1000,
        );
        expect(merged.events.map((e) => e.id)).toEqual(["b", "c", "a"]);
        expect(merged.total).toBe(3);
        expect(merged.truncated).toBe(false);
    });

    it("orders events of the same instant by id, so the order never jumps", () => {
        const at = "2026-02-01T00:00:00.000Z";
        const once = mergeHistory([{ events: [ev("x:1", at), ev("x:3", at)] }, { events: [ev("x:2", at)] }], 10).events.map((e) => e.id);
        const again = mergeHistory([{ events: [ev("x:2", at)] }, { events: [ev("x:3", at), ev("x:1", at)] }], 10).events.map((e) => e.id);
        expect(once).toEqual(["x:3", "x:2", "x:1"]);
        expect(again).toEqual(once);
        expect(compareEvents(ev("a", at), ev("a", at))).toBe(0);
    });

    it("keeps the newest events up to the limit and says there is more", () => {
        const events = Array.from({ length: 5 }, (_, i) => ev(`e${i}`, `2026-01-0${i + 1}T00:00:00.000Z`));
        const merged = mergeHistory([{ events }], 3);
        expect(merged.events.map((e) => e.id)).toEqual(["e4", "e3", "e2"]);
        expect(merged.truncated).toBe(true);
    });

    it("is truncated when a source had more than it returned, even under the limit", () => {
        expect(mergeHistory([{ events: [ev("a", "2026-01-01T00:00:00.000Z")], more: true }], 1000).truncated).toBe(true);
    });

    it("puts the summary cards together; a card no source filled stays null", () => {
        const merged = mergeHistory(
            [
                { events: [], summary: { movedIn: 2, movedOut: 1 } },
                { events: [], summary: { workOrders: 7, openWorkOrders: 2, lastService: "2026-11-30T10:00:00.000Z", maintenanceCost: null } },
            ],
            1000,
        );
        expect(merged.summary).toEqual({ workOrders: 7, openWorkOrders: 2, lastService: "2026-11-30T10:00:00.000Z", maintenanceCost: null, movedIn: 2, movedOut: 1 });
        expect(mergeHistory([], 1000).summary.workOrders).toBeNull();
    });
});

describe("resolvePeriod", () => {
    it("defaults to the last 12 months up to today", () => {
        expect(resolvePeriod(undefined, undefined, "2026-12-10")).toEqual({ from: "2025-12-11", to: "2026-12-10" });
        expect(resolvePeriod(undefined, "2026-06-30", "2026-12-10")).toEqual({ from: "2025-07-01", to: "2026-06-30" });
        expect(resolvePeriod("2026-01-01", undefined, "2026-12-10")).toEqual({ from: "2026-01-01", to: "2026-12-10" });
    });

    it("accepts exactly 5 years and refuses more", () => {
        expect(resolvePeriod("2021-12-11", "2026-12-10", "2026-12-10")).toEqual({ from: "2021-12-11", to: "2026-12-10" });
        expect(resolvePeriod("2021-12-10", "2026-12-10", "2026-12-10")).toEqual({ problem: "Choose a period of at most 5 years" });
    });

    it("refuses an end before the start", () => {
        expect(resolvePeriod("2026-12-10", "2026-12-01", "2026-12-10")).toEqual({ problem: "The end date must be on or after the start date" });
    });
});
