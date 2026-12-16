/**
 * File: src/communication/publish-window.spec.ts
 * Purpose: Unit tests of the publish window, the order on the Welcome home and the newsletter schedule.
 */
import { announcementState, byImportance, dueAction, publishProblem, scheduleProblem } from "./publish-window.js";

const today = "2026-12-16";

describe("announcementState", () => {
    const state = (startsOn: string, endsOn: string | null, status: "DRAFT" | "PUBLISHED" | "ARCHIVED" = "PUBLISHED") => announcementState({ status, startsOn, endsOn }, today);

    it("includes the first and the last day", () => {
        expect(state("2026-12-17", null)).toBe("SCHEDULED");
        expect(state("2026-12-16", "2026-12-16")).toBe("PUBLISHED");
        expect(state("2026-12-01", "2026-12-15")).toBe("EXPIRED");
    });

    it("without an end date it stays until it is archived", () => {
        expect(state("2020-01-01", null)).toBe("PUBLISHED");
        expect(state("2020-01-01", null, "ARCHIVED")).toBe("ARCHIVED");
    });

    it("a draft is a draft whatever the dates", () => expect(state("2026-12-01", "2026-12-31", "DRAFT")).toBe("DRAFT"));
});

describe("publishProblem", () => {
    it("refuses a window that is over or upside down", () => {
        expect(publishProblem({ startsOn: "2026-12-01", endsOn: "2026-12-15" }, today)).toMatch(/has passed/);
        expect(publishProblem({ startsOn: "2026-12-20", endsOn: "2026-12-19" }, today)).toMatch(/on or after/);
        expect(publishProblem({ startsOn: "2026-12-01", endsOn: null }, today)).toBeNull();
        expect(publishProblem({ startsOn: "2026-12-01", endsOn: today }, today)).toBeNull();
    });
});

describe("byImportance", () => {
    it("pinned, then important, then the newest", () => {
        const a = (id: string, pinned: boolean, priority: "NORMAL" | "IMPORTANT", startsOn: string) => ({ id, pinned, priority, startsOn, createdAt: new Date(0) });
        const list = [a("old", false, "NORMAL", "2026-12-01"), a("new", false, "NORMAL", "2026-12-10"), a("important", false, "IMPORTANT", "2026-12-01"), a("pinned", true, "NORMAL", "2026-11-01")];
        expect(list.sort(byImportance).map((x) => x.id)).toEqual(["pinned", "important", "new", "old"]);
    });
});

describe("newsletter schedule", () => {
    const now = new Date("2026-12-16T09:00:00Z");
    const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

    it("needs a time in the future, within a year", () => {
        expect(scheduleProblem(now, now)).toMatch(/future/);
        expect(scheduleProblem(at(1), now)).toBeNull();
        expect(scheduleProblem(at(24 * 366), now)).toMatch(/within a year/);
    });

    it("sends when due, and not more than a day late", () => {
        expect(dueAction(at(0.1), now)).toBe("WAIT");
        expect(dueAction(now, now)).toBe("SEND");
        expect(dueAction(at(-24), now)).toBe("SEND");
        expect(dueAction(at(-25), now)).toBe("MISSED");
    });
});
