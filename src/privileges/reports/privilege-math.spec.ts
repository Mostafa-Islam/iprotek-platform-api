/**
 * File: src/privileges/reports/privilege-math.spec.ts
 * Purpose: Months, the partner × month table, the attendance rate.
 */
import { attendanceRate, monthsBetween, perMonth } from "./privilege-math.js";

describe("privilege report figures", () => {
    it("lists months over a new year", () => {
        expect(monthsBetween("2026-11-15", "2027-01-03")).toEqual(["2026-11", "2026-12", "2027-01"]);
        expect(monthsBetween("2026-12-01", "2026-12-31")).toEqual(["2026-12"]);
    });

    it("counts per partner and month, most used first", () => {
        const rows = [{ name: "Cafe", month: "2026-11" }, { name: "Spa", month: "2026-12" }, { name: "Cafe", month: "2026-12" }];
        expect(perMonth(rows, ["2026-11", "2026-12"])).toEqual([
            { name: "Cafe", "2026-11": 1, "2026-12": 1, total: 2 },
            { name: "Spa", "2026-11": 0, "2026-12": 1, total: 1 },
        ]);
    });

    it("rates only marked seats", () => {
        expect(attendanceRate(0, 0)).toBeNull();
        expect(attendanceRate(2, 1)).toBe(66.7);
    });
});
