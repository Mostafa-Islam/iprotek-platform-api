/**
 * File: src/maintenance/defects/defect-rules.spec.ts
 * Purpose: Checks THE defect rules: eligibility (covering ACTIVE period + reported between handover and end date, both
 *          days included; closed / ended / before handover / not covered → not eligible with the reason; several periods),
 *          overdue (contractor statuses only, company today) and the default target date by severity.
 *          Run: npm test
 */
import { defaultTargetDate, eligibility, isDefectOverdue, type PeriodCandidate } from "./defect-rules.js";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const period = (over: Partial<PeriodCandidate> = {}): PeriodCandidate => ({
    id: "p1",
    code: "DLP-0001",
    vendorId: "v1",
    vendorName: "Al Jazeera Contracting",
    buildingId: "b1",
    levelIds: [],
    unitIds: [],
    handoverDate: d("2026-01-01"),
    endDate: d("2026-12-31"),
    status: "ACTIVE",
    ...over,
});
const unit = { buildingId: "b1", levelId: "l3", unitId: "u301" };

describe("eligibility", () => {
    it("is eligible inside an ACTIVE period that covers the place, both end days included", () => {
        for (const day of ["2026-01-01", "2026-06-15", "2026-12-31"]) {
            const r = eligibility(unit, d(day), [period()]);
            expect(r.eligible).toBe(true);
            expect(r.periods.map((p) => p.id)).toEqual(["p1"]);
        }
        expect(eligibility(unit, d("2026-06-15"), [period()]).reason).toBe("Covered by DLP-0001 (Al Jazeera Contracting) until 31 Dec 2026");
    });

    it("is not eligible after the end date or before the handover, and says why", () => {
        expect(eligibility(unit, d("2027-01-01"), [period()])).toEqual({ eligible: false, reason: "Reported after the DLP ended on 31 Dec 2026 (DLP-0001)", periods: [] });
        expect(eligibility(unit, d("2025-12-31"), [period()]).reason).toBe("Reported before the handover on 01 Jan 2026 (DLP-0001)");
    });

    it("is not eligible when the covering period is CLOSED", () => {
        expect(eligibility(unit, d("2026-06-15"), [period({ status: "CLOSED" })]).reason).toBe("The DLP period covering this place is closed (DLP-0001)");
    });

    it("is not eligible when no period covers the place (other building, other levels / units)", () => {
        expect(eligibility(unit, d("2026-06-15"), [period({ buildingId: "b2" })]).reason).toBe("No DLP period covers this place");
        expect(eligibility(unit, d("2026-06-15"), [period({ levelIds: ["l1"], unitIds: ["u101"] })]).eligible).toBe(false);
        expect(eligibility(unit, d("2026-06-15"), [period({ levelIds: ["l3"] })]).eligible).toBe(true);
        expect(eligibility(unit, d("2026-06-15"), [])).toMatchObject({ eligible: false });
    });

    it("returns every matching period when several cover the place (the office picks one)", () => {
        const mep = period({ id: "p2", code: "DLP-0002", vendorName: "Doha MEP", endDate: d("2027-12-31") });
        const r = eligibility(unit, d("2026-06-15"), [period(), mep]);
        expect(r.periods.map((p) => p.code)).toEqual(["DLP-0001", "DLP-0002"]);
        expect(r.reason).toContain("and 1 more period(s)");
        // after the first one ended, only the longer one is left
        expect(eligibility(unit, d("2027-03-01"), [period(), mep]).periods.map((p) => p.code)).toEqual(["DLP-0002"]);
    });
});

describe("isDefectOverdue", () => {
    const today = d("2026-12-12");

    it("is overdue only with the contractor and past the target date", () => {
        for (const s of ["SENT", "INSPECTED", "REOPENED"] as const) expect(isDefectOverdue(s, d("2026-12-11"), today)).toBe(true);
        expect(isDefectOverdue("SENT", d("2026-12-12"), today)).toBe(false); // due today is not late
        expect(isDefectOverdue("SENT", null, today)).toBe(false);
    });

    it("is never overdue once rectified, closed or before sending", () => {
        for (const s of ["RECTIFIED", "CLOSED", "ELIGIBLE", "REPORTED", "CONVERTED"] as const) expect(isDefectOverdue(s, d("2026-01-01"), today)).toBe(false);
    });
});

describe("defaultTargetDate", () => {
    it("adds the severity's days", () => {
        const days = { LOW: 30, MEDIUM: 14, HIGH: 7, CRITICAL: 1 };
        expect(defaultTargetDate(d("2026-12-12"), "CRITICAL", days)).toEqual(d("2026-12-13"));
        expect(defaultTargetDate(d("2026-12-12"), "LOW", days)).toEqual(d("2027-01-11"));
    });
});
