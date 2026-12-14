/**
 * File: src/leasing/deposits/deposit-rules.spec.ts
 * Purpose: Unit tests of THE deposit rules (Step 39): deductions + refund = held (never more), unpaid rent at most what is
 *          owed, the top-up of a renewal (higher → due, lower → the extra stays held), four-eyes, what waits for a refund.
 *          Run: npm test
 */
import { approverProblem, depositState, settlementAmounts, topUpDue } from "./deposit-rules.js";

describe("settlement", () => {
    it("refunds what is left after the deductions", () => {
        expect(settlementAmounts(9000, [{ kind: "DAMAGE", amount: 1200.5 }, { kind: "UNPAID_RENT", amount: 800 }], 800)).toEqual({ problem: null, deducted: 2000.5, unpaidRent: 800, refund: 6999.5 });
        expect(settlementAmounts(9000, [], 0)).toMatchObject({ refund: 9000 });
        expect(settlementAmounts(9000, [{ kind: "DAMAGE", amount: 9000 }], 0)).toMatchObject({ refund: 0 });
    });

    it("never more than held, never more rent than owed", () => {
        expect(settlementAmounts(9000, [{ kind: "DAMAGE", amount: 9000.01 }], 0).problem).toContain("more than the deposit held");
        expect(settlementAmounts(9000, [{ kind: "UNPAID_RENT", amount: 900 }], 800).problem).toContain("owes QAR 800.00");
        expect(settlementAmounts(0, [], 0).problem).toContain("Nothing is held");
    });
});

describe("top-up of a renewal", () => {
    it("shows the difference when the new deposit is higher; a lower one keeps the extra held", () => {
        expect(topUpDue(9900, 9500)).toBe(400);
        expect(topUpDue(9900, 0, 9500)).toBe(400); // signed, the old lease still holds it
        expect(topUpDue(9000, 9500)).toBe(0);
        expect(topUpDue(null, 0)).toBe(0);
    });
});

describe("approval + state", () => {
    it("four-eyes", () => {
        expect(approverProblem(true, "u1", "u1")).toContain("another approver");
        expect(approverProblem(true, "u1", "u2")).toBeNull();
        expect(approverProblem(false, "u1", "u1")).toBeNull();
    });

    it("waits for a refund when the lease ended or the offer is off", () => {
        const d = { status: "HELD", heldAmount: 9000 };
        expect(depositState({ ...d, contractStatus: "ACTIVE" })).toBe("held");
        for (const contractStatus of ["TERMINATED", "EXPIRED", "CANCELLED"]) expect(depositState({ ...d, contractStatus })).toBe("to-refund");
        expect(depositState({ ...d, offerStatus: "ACCEPTED" })).toBe("held");
        expect(depositState({ ...d, offerStatus: "WITHDRAWN" })).toBe("to-refund");
        expect(depositState({ status: "SETTLED", heldAmount: 0, contractStatus: "TERMINATED" })).toBe("closed");
        expect(depositState({ ...d, heldAmount: 0, contractStatus: "TERMINATED" })).toBe("closed");
    });
});
