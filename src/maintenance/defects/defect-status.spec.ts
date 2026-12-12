/**
 * File: src/maintenance/defects/defect-status.spec.ts
 * Purpose: Checks the defect status flow (assessment, contractor loop, verify / reopen, convert / back-charge) and that
 *          CLOSED / CONVERTED / CANCELLED are final.
 *          Run: npm test
 */
import { canMoveDefect, CONTRACTOR_STATUSES, DEFECT_TRANSITIONS, defectMoveError, FINAL_DEFECT_STATUSES, isBackCharge, OPEN_DEFECT_STATUSES } from "./defect-status.js";

describe("defect status flow", () => {
    it("assesses a reported defect, and lets the office change its mind before sending", () => {
        expect(canMoveDefect("REPORTED", "ELIGIBLE")).toBe(true);
        expect(canMoveDefect("REPORTED", "NOT_ELIGIBLE")).toBe(true);
        expect(canMoveDefect("ELIGIBLE", "NOT_ELIGIBLE")).toBe(true);
        expect(canMoveDefect("NOT_ELIGIBLE", "ELIGIBLE")).toBe(true);
        expect(canMoveDefect("REPORTED", "SENT")).toBe(false); // assess first
    });

    it("sends only eligible defects to the contractor", () => {
        expect(canMoveDefect("ELIGIBLE", "SENT")).toBe(true);
        expect(canMoveDefect("NOT_ELIGIBLE", "SENT")).toBe(false);
    });

    it("lets the contractor rectify with or without a joint inspection", () => {
        expect(canMoveDefect("SENT", "INSPECTED")).toBe(true);
        expect(canMoveDefect("SENT", "RECTIFIED")).toBe(true);
        expect(canMoveDefect("INSPECTED", "INSPECTED")).toBe(true); // a second inspection
        expect(canMoveDefect("INSPECTED", "RECTIFIED")).toBe(true);
    });

    it("verifies or reopens a rectified defect", () => {
        expect(canMoveDefect("RECTIFIED", "CLOSED")).toBe(true);
        expect(canMoveDefect("RECTIFIED", "REOPENED")).toBe(true);
        expect(canMoveDefect("REOPENED", "RECTIFIED")).toBe(true);
        expect(canMoveDefect("SENT", "CLOSED")).toBe(false); // verify only after "rectified"
    });

    it("converts not eligible defects, and back-charges from the contractor's statuses", () => {
        expect(canMoveDefect("NOT_ELIGIBLE", "CONVERTED")).toBe(true);
        expect(isBackCharge("NOT_ELIGIBLE")).toBe(false);
        for (const s of CONTRACTOR_STATUSES) {
            expect(canMoveDefect(s, "CONVERTED")).toBe(true);
            expect(isBackCharge(s)).toBe(true);
        }
        expect(canMoveDefect("ELIGIBLE", "CONVERTED")).toBe(false); // send it to the contractor first
        expect(canMoveDefect("RECTIFIED", "CONVERTED")).toBe(false);
    });

    it("cancels only before it is sent", () => {
        for (const s of ["REPORTED", "ELIGIBLE", "NOT_ELIGIBLE"] as const) expect(canMoveDefect(s, "CANCELLED")).toBe(true);
        for (const s of ["SENT", "INSPECTED", "RECTIFIED", "REOPENED"] as const) expect(canMoveDefect(s, "CANCELLED")).toBe(false);
    });

    it("keeps CLOSED, CONVERTED and CANCELLED final, with a clear message", () => {
        for (const s of FINAL_DEFECT_STATUSES) {
            expect(DEFECT_TRANSITIONS[s]).toEqual([]);
            expect(OPEN_DEFECT_STATUSES).not.toContain(s);
        }
        expect(defectMoveError("DEF-000001", "CLOSED", "REOPENED")).toBe("DEF-000001 is closed — it can't change any more");
        expect(defectMoveError("DEF-000001", "REPORTED", "SENT")).toBe('DEF-000001 can\'t go from "Reported" to "Sent to contractor"');
    });
});
