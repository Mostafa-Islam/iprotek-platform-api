/**
 * File: src/maintenance/work-requests/work-request-status.spec.ts
 * Purpose: Checks the work-request status flow (convert once, withdraw only when submitted, final states).
 *          Run: npm test
 */
import { canMoveRequest, requestMoveError, TRANSITIONS } from "./work-request-status.js";

describe("work-request status flow", () => {
    it("lets a reviewer approve, reject or convert", () => {
        expect(canMoveRequest("SUBMITTED", "APPROVED")).toBe(true);
        expect(canMoveRequest("SUBMITTED", "CONVERTED")).toBe(true);
        expect(canMoveRequest("APPROVED", "CONVERTED")).toBe(true);
        expect(canMoveRequest("APPROVED", "REJECTED")).toBe(true);
    });

    it("lets the requester withdraw only a submitted request", () => {
        expect(canMoveRequest("SUBMITTED", "CANCELLED")).toBe(true);
        expect(canMoveRequest("APPROVED", "CANCELLED")).toBe(false);
        expect(requestMoveError("WR-000001", "APPROVED", "CANCELLED")).toContain("Only submitted requests can be withdrawn");
    });

    it("converts only once and keeps final states final", () => {
        expect(canMoveRequest("CONVERTED", "CONVERTED")).toBe(false);
        expect(requestMoveError("WR-000002", "CONVERTED", "CONVERTED")).toBe("WR-000002 is already converted to a work order");
        for (const s of ["REJECTED", "CONVERTED", "CANCELLED"] as const) expect(TRANSITIONS[s]).toEqual([]);
    });
});
