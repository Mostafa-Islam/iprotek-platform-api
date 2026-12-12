/**
 * File: src/residents/stay-rules.spec.ts
 * Purpose: Unit tests of the stay date rules (move-out / move date: not in the future, not before the move-in).
 */
import { fromPlainDate, newStayStart, stayDateProblem, toPlainDate } from "./stay-rules.js";

describe("stayDateProblem", () => {
    const rule = { today: "2026-12-10", movedInOn: "2026-03-01" };

    it("accepts today, the move-in day and any day between", () => {
        expect(stayDateProblem("2026-12-10", "move-out", rule)).toBeNull();
        expect(stayDateProblem("2026-03-01", "move-out", rule)).toBeNull();
        expect(stayDateProblem("2026-07-15", "move", rule)).toBeNull();
    });

    it("refuses a date in the future", () => {
        expect(stayDateProblem("2026-12-11", "move-out", rule)).toBe("The move-out date can't be in the future");
        expect(stayDateProblem("2027-01-01", "move", rule)).toBe("The move date can't be in the future");
    });

    it("refuses a date before the stay's move-in", () => {
        expect(stayDateProblem("2026-02-28", "move-out", rule)).toBe("The move-out date can't be before the move-in date (2026-03-01)");
    });

    it("has no lower limit without a move-in date", () => {
        expect(stayDateProblem("2000-01-01", "move", { today: "2026-12-10" })).toBeNull();
    });
});

describe("stay date helpers", () => {
    it("starts a new stay on the typed date, else today", () => {
        expect(newStayStart("2026-05-01", "2026-12-10")).toBe("2026-05-01");
        expect(newStayStart(null, "2026-12-10")).toBe("2026-12-10");
        expect(newStayStart("", "2026-12-10")).toBe("2026-12-10");
    });

    it("turns plain dates into UTC midnights and back", () => {
        expect(toPlainDate("2026-03-01").toISOString()).toBe("2026-03-01T00:00:00.000Z");
        expect(fromPlainDate(toPlainDate("2026-03-01"))).toBe("2026-03-01");
    });
});
