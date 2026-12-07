/**
 * File: src/maintenance/work-orders/work-order-status.spec.ts
 * Purpose: Checks the work-order status flow (allowed / refused moves and their messages).
 *          Run: npm test
 */
import { canMove, moveError, TRANSITIONS } from "./work-order-status.js";

describe("work-order status flow", () => {
    it("allows the normal path", () => {
        expect(canMove("OPEN", "IN_PROGRESS")).toBe(true);
        expect(canMove("IN_PROGRESS", "ON_HOLD")).toBe(true);
        expect(canMove("ON_HOLD", "IN_PROGRESS")).toBe(true);
        expect(canMove("IN_PROGRESS", "COMPLETED")).toBe(true);
        expect(canMove("COMPLETED", "CLOSED")).toBe(true);
    });

    it("allows reopen and cancel", () => {
        expect(canMove("COMPLETED", "IN_PROGRESS")).toBe(true);
        for (const from of ["OPEN", "IN_PROGRESS", "ON_HOLD"] as const) expect(canMove(from, "CANCELLED")).toBe(true);
    });

    it("refuses skipping steps, with a clear message", () => {
        expect(canMove("OPEN", "COMPLETED")).toBe(false);
        expect(moveError("OPEN", "COMPLETED")).toContain("start it first");
        expect(canMove("ON_HOLD", "COMPLETED")).toBe(false);
        expect(canMove("COMPLETED", "CANCELLED")).toBe(false);
    });

    it("keeps CLOSED and CANCELLED final", () => {
        expect(TRANSITIONS.CLOSED).toEqual([]);
        expect(TRANSITIONS.CANCELLED).toEqual([]);
        expect(moveError("CLOSED", "IN_PROGRESS")).toBe("Closed work orders can't change status");
    });
});
