/**
 * File: src/leasing/reports/leasing-report-math.spec.ts
 * Purpose: Checks THE Leasing report numbers: vacancy (leasable only, rate, asking rent, days vacant), pipeline conversion
 *          (won ÷ closed), days to win, groups, rent vs asking, counts per label / month. Run: npm test
 */
import { countBy, daysVacant, occupancyFigures, occupancyPerBuilding, perMonth, pipelineBy, pipelineFigures, rentVsAsking, type EnquiryReportRow, type UnitStateRow } from "./leasing-report-math.js";

const unit = (state: UnitStateRow["state"], buildingName = "Pearl", askingRent: number | null = null): UnitStateRow => ({ state, buildingName, askingRent });

describe("occupancy", () => {
    it("counts only leasable units in the vacancy rate", () => {
        const rows = [unit("LEASED"), unit("LEASED"), unit("UNDER_OFFER"), unit("VACANT", "Pearl", 9000), unit("VACANT", "Lusail", 7000), unit("OFF_MARKET"), unit("OFF_MARKET")];
        expect(occupancyFigures(rows)).toEqual({ units: 7, leasable: 5, leased: 2, underOffer: 1, vacant: 2, offMarket: 2, vacancyRate: 40, avgAskingVacant: 8000 });
        expect(occupancyFigures([unit("OFF_MARKET")]).vacancyRate).toBeNull(); // nothing leasable
        expect(occupancyPerBuilding(rows).map((b) => [b.building, b.vacancyRate])).toEqual([["Lusail", 100], ["Pearl", 25]]);
    });

    it("counts days vacant since the last lease ended", () => {
        expect(daysVacant("2026-11-30", "2026-12-13")).toBe(13);
        expect(daysVacant(null, "2026-12-13")).toBeNull();
        expect(daysVacant("2026-12-20", "2026-12-13")).toBe(0); // ends later (a notice) → not vacant days yet
    });
});

const enq = (status: string, over: Partial<EnquiryReportRow> = {}): EnquiryReportRow => ({
    status,
    source: "WALK_IN",
    createdAt: new Date("2026-11-01T00:00:00Z"),
    closedAt: null,
    officer: "Sara",
    lostReason: null,
    viewings: 1,
    offers: 0,
    ...over,
});

describe("pipeline", () => {
    it("converts won ÷ (won + lost) — open ones don't count", () => {
        const rows = [enq("WON", { closedAt: new Date("2026-11-11T00:00:00Z") }), enq("WON", { closedAt: new Date("2026-11-21T00:00:00Z") }), enq("LOST"), enq("NEW"), enq("OFFERED")];
        expect(pipelineFigures(rows)).toEqual({ total: 5, open: 2, won: 2, lost: 1, conversion: 66.7, avgDaysToWin: 15 });
        expect(pipelineFigures([enq("NEW")]).conversion).toBeNull();
    });

    it("groups by source with their own conversion", () => {
        const rows = [enq("WON", { source: "AGENT", offers: 1 }), enq("LOST", { source: "AGENT" }), enq("NEW", { source: "WEBSITE", viewings: 0 })];
        expect(pipelineBy(rows, (r) => r.source)).toEqual([
            { label: "AGENT", enquiries: 2, viewings: 2, offers: 1, won: 1, lost: 1, conversion: 50 },
            { label: "WEBSITE", enquiries: 1, viewings: 0, offers: 0, won: 0, lost: 0, conversion: null },
        ]);
    });

    it("compares rents with the asking rent", () => {
        expect(rentVsAsking([{ monthlyRent: 9000, askingRent: 10000 }, { monthlyRent: 10000, askingRent: 10000 }, { monthlyRent: 8000, askingRent: null }])).toBe(-5);
        expect(rentVsAsking([{ monthlyRent: 8000, askingRent: null }])).toBeNull();
    });
});

describe("helpers", () => {
    it("counts by label and per month", () => {
        expect(countBy(["b", "a", "b"], (x) => x)).toEqual([{ label: "b", value: 2 }, { label: "a", value: 1 }]);
        expect(perMonth(["2027-02-10", "2027-01-31", "2027-01-05"])).toEqual([{ label: "2027-01", value: 2 }, { label: "2027-02", value: 1 }]);
    });
});
