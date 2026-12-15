/**
 * File: src/leasing/commissions/commissions.spec.ts
 * Purpose: Unit tests of the agent commission rules and flow (Step 40, #13). Run: npm test
 */
import { commissionAmount, commissionApproverProblem, commissionTermsProblem } from "./commission-rules.js";
import { commissionMoveProblem, COMMISSION_STATUSES, COMMISSION_TRANSITIONS } from "./commission-status.js";

describe("commission amount", () => {
    it("is a share of the annual rent, or months of rent, in whole dirhams", () => {
        expect(commissionAmount("MONTHS_OF_RENT", 0.5, 9000)).toBe(4500);
        expect(commissionAmount("MONTHS_OF_RENT", 1, 8750.5)).toBe(8750.5);
        expect(commissionAmount("PERCENT_OF_ANNUAL_RENT", 5, 9000)).toBe(5400);
        expect(commissionAmount("PERCENT_OF_ANNUAL_RENT", 2.5, 3333.33)).toBe(1000); // 999.999 rounded
        expect(commissionAmount("MONTHS_OF_RENT", 0, 9000)).toBe(0);
    });

    it("limits the terms", () => {
        expect(commissionTermsProblem("PERCENT_OF_ANNUAL_RENT", 101)).toMatch(/at most 100/);
        expect(commissionTermsProblem("MONTHS_OF_RENT", 13)).toMatch(/12 months/);
        expect(commissionTermsProblem("MONTHS_OF_RENT", 0.5)).toBeNull();
    });
});

describe("commission flow", () => {
    it("is DUE → APPROVED → PAID, cancelled only before it is paid", () => {
        expect(commissionMoveProblem("DUE", "APPROVED")).toBeNull();
        expect(commissionMoveProblem("APPROVED", "PAID")).toBeNull();
        expect(commissionMoveProblem("DUE", "PAID")).toMatch(/approver must approve/);
        expect(commissionMoveProblem("PAID", "CANCELLED")).toMatch(/already paid/);
        for (const s of COMMISSION_STATUSES) for (const to of COMMISSION_TRANSITIONS[s]) expect(COMMISSION_STATUSES).toContain(to);
    });

    it("four-eyes: who activated the lease can't approve it (when the setting is on)", () => {
        expect(commissionApproverProblem(true, "u1", "u1")).toMatch(/another approver/);
        expect(commissionApproverProblem(true, "u1", "u2")).toBeNull();
        expect(commissionApproverProblem(false, "u1", "u1")).toBeNull();
    });
});
