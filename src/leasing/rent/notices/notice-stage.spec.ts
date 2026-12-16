/**
 * File: src/leasing/rent/notices/notice-stage.spec.ts
 * Purpose: Unit tests of the overdue notice rule: which stage, on which day, once, never for paid or old debts. Run: npm test
 */
import { addDaysIso } from "../../contracts/lease-rules.js";
import { candidateDueDates, overdueSince, stageToSend, type NoticeStage } from "./notice-stage.js";

const S = { graceDays: 5, reminder1Days: 7, reminder2Days: 14 };
const due = { status: "DUE", dueDate: "2026-12-01" };
const SINCE = "2026-12-07"; // 1 Dec + 5 grace days → late from the 7th
const on = (day: number, sent: NoticeStage[] = [], i = due) => stageToSend(i, sent, addDaysIso(SINCE, day), S);

describe("stageToSend", () => {
    it("starts the day after the grace days", () => {
        expect(overdueSince("2026-12-01", 5)).toBe(SINCE);
        expect(on(-1)).toBeNull(); // the last grace day
        expect(on(0)).toBe("OVERDUE");
    });

    it("sends the reminders 7 and 14 days later", () => {
        expect(on(6, ["OVERDUE"])).toBeNull();
        expect(on(7, ["OVERDUE"])).toBe("REMINDER_1");
        expect(on(13, ["OVERDUE", "REMINDER_1"])).toBeNull();
        expect(on(14, ["OVERDUE", "REMINDER_1"])).toBe("REMINDER_2");
        expect(on(15, ["OVERDUE", "REMINDER_1", "REMINDER_2"])).toBeNull();
    });

    it("sends only the newest stage when some were missed, and never goes back", () => {
        expect(on(8)).toBe("REMINDER_1");
        expect(on(3, ["REMINDER_1"])).toBeNull(); // the grace days were made longer afterwards
    });

    it("skips old debts", () => {
        expect(on(21)).toBe("REMINDER_2");
        expect(on(22)).toBeNull();
        expect(on(200)).toBeNull();
    });

    it("sends nothing once it is paid, waived or cancelled; a part payment is still late", () => {
        for (const status of ["PAID", "WAIVED", "CANCELLED"]) expect(on(0, [], { ...due, status })).toBeNull();
        expect(on(0, [], { ...due, status: "PART_PAID" })).toBe("OVERDUE");
    });

    it("looks at exactly the due dates that can have a notice", () => {
        const today = "2026-12-28";
        const { from, to } = candidateDueDates(today, S);
        const stage = (dueDate: string) => stageToSend({ status: "DUE", dueDate }, [], today, S);
        expect([stage(from), stage(to)]).toEqual(["REMINDER_2", "OVERDUE"]);
        expect([stage(addDaysIso(from, -1)), stage(addDaysIso(to, 1))]).toEqual([null, null]);
    });
});
