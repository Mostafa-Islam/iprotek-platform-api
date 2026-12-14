/**
 * File: src/leasing/cheques/cheque-status.spec.ts
 * Purpose: Unit tests of the post-dated cheque flow (Step 39): allowed moves, final states, and when a cheque in hand must
 *          go back to the tenant instead of to the bank. Run: npm test
 */
import { canMoveCheque, CHEQUE_STATUSES, CHEQUE_TRANSITIONS, chequeMoveProblem, returnReason } from "./cheque-status.js";

describe("cheque flow", () => {
    it("allows only the agreed moves", () => {
        const allowed = CHEQUE_STATUSES.flatMap((from) => CHEQUE_STATUSES.filter((to) => canMoveCheque(from, to)).map((to) => `${from}>${to}`));
        expect(allowed).toEqual(["RECEIVED>DEPOSITED", "RECEIVED>RETURNED_TO_TENANT", "RECEIVED>CANCELLED", "DEPOSITED>CLEARED", "DEPOSITED>BOUNCED", "CLEARED>BOUNCED", "BOUNCED>REPLACED"]);
    });

    it("explains a refused move", () => {
        expect(chequeMoveProblem("RECEIVED", "DEPOSITED")).toBeNull();
        expect(chequeMoveProblem("RECEIVED", "CLEARED")).toBe('A cheque that is "In hand" can\'t be set to "Cleared"');
        for (const s of CHEQUE_STATUSES.filter((x) => !CHEQUE_TRANSITIONS[x].length)) expect(chequeMoveProblem(s, "DEPOSITED")).toContain("already");
    });

    it("sends a cheque nobody needs any more back to the tenant", () => {
        const c = { status: "RECEIVED" as const, contractStatus: "ACTIVE", installmentNumber: 4, installmentStatus: "DUE" as string | null };
        expect(returnReason(c)).toBeNull();
        expect(returnReason({ ...c, installmentStatus: null, contractStatus: "SIGNED" })).toBeNull(); // waits for the activation
        expect(returnReason({ ...c, installmentStatus: null, contractStatus: "CANCELLED" })).toBe("The lease was cancelled");
        expect(returnReason({ ...c, installmentStatus: "CANCELLED", contractStatus: "TERMINATED" })).toContain("the lease ended");
        expect(returnReason({ ...c, installmentStatus: "PAID" })).toContain("already paid");
        expect(returnReason({ ...c, status: "BOUNCED", installmentStatus: "PAID" })).toBeNull(); // only cheques in hand
    });
});
