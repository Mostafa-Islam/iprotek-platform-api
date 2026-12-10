/**
 * File: src/maintenance/work-orders/work-order-status.spec.ts
 * Purpose: Checks the work-order status flow (allowed / refused moves and their messages) and the
 *          rules for completing (notes, checklist, the "after photo" setting).
 *          Run: npm test
 */
import { canMove, completionProblem, moveError, TRANSITIONS } from "./work-order-status.js";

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

describe("completing a work order", () => {
    const ready = { notes: "Replaced the filter", openTasks: 0, afterPhotos: 0, requireAfterPhoto: false };

    it("needs notes and a ticked checklist", () => {
        expect(completionProblem(ready)).toBeNull();
        expect(completionProblem({ ...ready, notes: null })).toBe("Add completion notes to complete the work order");
        expect(completionProblem({ ...ready, openTasks: 2 })).toBe("Tick all checklist items before completing (2 left)");
    });

    it("needs an after photo only when the setting is on", () => {
        expect(completionProblem({ ...ready, requireAfterPhoto: true })).toBe("Add an after photo before completing");
        expect(completionProblem({ ...ready, requireAfterPhoto: true, afterPhotos: 1 })).toBeNull();
        expect(completionProblem({ ...ready, requireAfterPhoto: false, afterPhotos: 0 })).toBeNull(); // off by default
    });

    it("reports the first problem (notes before checklist before photo)", () => {
        expect(completionProblem({ notes: null, openTasks: 3, afterPhotos: 0, requireAfterPhoto: true })).toContain("completion notes");
        expect(completionProblem({ ...ready, openTasks: 1, requireAfterPhoto: true })).toContain("checklist");
    });
});
