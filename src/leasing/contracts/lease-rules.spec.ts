/**
 * File: src/leasing/contracts/lease-rules.spec.ts
 * Purpose: Checks THE leasing rules (lease-rules.ts): term dates, overlap (units and whole building), expiry bands /
 *          ended / renewal signed / not started, approval mode + four-eyes, terms, activation, notice and end dates.
 *          Run: npm test
 */
import {
    activationProblem,
    addMonthsIso,
    datesOverlap,
    daysBetween,
    endDateProblem,
    expiryInfo,
    findOverlap,
    fourEyesProblem,
    freeMonthsProblem,
    holdingEnd,
    needsApproval,
    noticeProblem,
    termEndDate,
    termMonthsOf,
    termProblem,
} from "./lease-rules.js";

describe("term dates", () => {
    it("adds months and keeps the end date inclusive", () => {
        expect(termEndDate("2026-01-01", 12)).toBe("2026-12-31");
        expect(termEndDate("2026-03-15", 6)).toBe("2026-09-14");
        expect(addMonthsIso("2026-01-31", 1)).toBe("2026-02-28"); // short month → last day
        expect(addMonthsIso("2028-01-31", 1)).toBe("2028-02-29"); // leap year
        expect(daysBetween("2026-01-01", "2026-01-31")).toBe(30);
        expect(daysBetween("2026-01-31", "2026-01-01")).toBe(-30);
    });

    it("reads the term back in whole months (renewals keep the length)", () => {
        expect(termMonthsOf("2026-01-01", "2026-12-31")).toBe(12);
        expect(termMonthsOf("2026-03-15", "2028-03-14")).toBe(24);
        expect(termMonthsOf("2026-01-01", "2026-12-20")).toBeNull(); // not whole months
    });
});

describe("overlap", () => {
    const lease = { code: "LSE-000001", startDate: "2026-01-01", endDate: "2026-12-31", unitIds: ["u1"] };

    it("counts the first and last day (both included)", () => {
        expect(datesOverlap({ startDate: "2026-12-31", endDate: "2027-12-30" }, lease)).toBe(true);
        expect(datesOverlap({ startDate: "2027-01-01", endDate: "2027-12-31" }, lease)).toBe(false); // the renewal day after
    });

    it("only clashes on the same unit", () => {
        expect(findOverlap({ startDate: "2026-06-01", endDate: "2027-05-31", unitIds: ["u1"] }, [lease])?.code).toBe("LSE-000001");
        expect(findOverlap({ startDate: "2026-06-01", endDate: "2027-05-31", unitIds: ["u2"] }, [lease])).toBeNull();
    });

    it("treats no units as the whole building (management agreements)", () => {
        const wholeBuilding = { code: "MGT-0001", startDate: "2026-01-01", endDate: "2026-12-31", unitIds: [] };
        expect(findOverlap({ startDate: "2026-05-01", endDate: "2027-04-30", unitIds: ["u9"] }, [wholeBuilding])?.code).toBe("MGT-0001");
        expect(findOverlap({ startDate: "2026-05-01", endDate: "2027-04-30", unitIds: [] }, [lease])?.code).toBe("LSE-000001");
        expect(findOverlap({ startDate: "2027-01-01", endDate: "2027-12-31", unitIds: [] }, [wholeBuilding])).toBeNull();
    });

    it("holds only until the planned end once notice is given", () => {
        expect(holdingEnd({ endDate: "2026-12-31", plannedEndDate: "2026-08-31" })).toBe("2026-08-31");
        expect(holdingEnd({ endDate: "2026-12-31", plannedEndDate: null })).toBe("2026-12-31");
    });
});

describe("expiryInfo", () => {
    const active = { status: "ACTIVE" as const, startDate: "2026-01-01", endDate: "2026-12-31" };

    it("puts an active lease in the tightest band", () => {
        expect(expiryInfo(active, "2026-12-01")).toMatchObject({ state: "expiring", daysLeft: 30, band: 30, alert: "expiring" });
        expect(expiryInfo(active, "2026-11-16")).toMatchObject({ state: "expiring", daysLeft: 45, band: 60 });
        expect(expiryInfo(active, "2026-10-02")).toMatchObject({ state: "expiring", daysLeft: 90, band: 90 });
        expect(expiryInfo(active, "2026-10-01")).toMatchObject({ state: "active", daysLeft: 91, band: null, alert: null });
        expect(expiryInfo(active, "2026-12-31")).toMatchObject({ state: "expiring", daysLeft: 0, band: 30 }); // last day
    });

    it("says ended — not renewed after the end date", () => {
        expect(expiryInfo(active, "2027-01-05")).toMatchObject({ state: "ended", daysLeft: -5, alert: "ended", band: null });
    });

    it("gives no alert when the renewal is signed (a draft renewal still alerts)", () => {
        expect(expiryInfo({ ...active, renewalStatus: "SIGNED" }, "2026-12-20")).toMatchObject({ state: "renewal-signed", alert: null, band: null });
        expect(expiryInfo({ ...active, renewalStatus: "SIGNED" }, "2027-01-05")).toMatchObject({ state: "renewal-signed", alert: null });
        expect(expiryInfo({ ...active, renewalStatus: "DRAFT" }, "2026-12-20")).toMatchObject({ state: "expiring", alert: "expiring" });
    });

    it("counts to the planned end after a notice", () => {
        expect(expiryInfo({ ...active, plannedEndDate: "2026-06-30" }, "2026-06-01")).toMatchObject({ daysLeft: 29, band: 30 });
    });

    it("tells when a signed lease starts, and nothing for the others", () => {
        expect(expiryInfo({ ...active, status: "SIGNED" }, "2025-12-22")).toMatchObject({ state: "not-started", startsIn: 10, alert: null });
        expect(expiryInfo({ ...active, status: "SIGNED" }, "2026-01-03")).toMatchObject({ startsIn: 0 });
        for (const status of ["DRAFT", "RENEWED", "TERMINATED", "EXPIRED", "CANCELLED"] as const) {
            expect(expiryInfo({ ...active, status }, "2026-12-20")).toEqual({ state: "none", daysLeft: null, band: null, alert: null, startsIn: null });
        }
    });
});

describe("approval", () => {
    const offer = { monthlyRent: 9000, askingRent: 9000, freeMonths: 0 };

    it("follows the settings mode", () => {
        expect(needsApproval("ALWAYS", offer)).toBe(true);
        expect(needsApproval("NEVER", { ...offer, monthlyRent: 1 })).toBe(false);
        expect(needsApproval("BELOW_ASKING", offer)).toBe(false);
        expect(needsApproval("BELOW_ASKING", { ...offer, monthlyRent: 8500 })).toBe(true);
        expect(needsApproval("BELOW_ASKING", { ...offer, freeMonths: 1 })).toBe(true);
        expect(needsApproval("BELOW_ASKING", { ...offer, askingRent: null })).toBe(true); // no asking rent → ask
    });

    it("keeps the submitter from approving their own offer (four-eyes)", () => {
        expect(fourEyesProblem(true, "u1", "u1")).toMatch(/another approver/);
        expect(fourEyesProblem(true, "u1", "u2")).toBeNull();
        expect(fourEyesProblem(false, "u1", "u1")).toBeNull();
    });
});

describe("terms", () => {
    it("needs an end after the start and at most 10 years", () => {
        expect(termProblem("2026-01-01", "2026-01-01")).toMatch(/after the start/);
        expect(termProblem("2026-01-01", "2036-01-01")).toMatch(/10 years/);
        expect(termProblem("2026-01-01", "2026-12-31")).toBeNull();
    });

    it("keeps some rent to pay after the free months", () => {
        expect(freeMonthsProblem(12, "2026-01-01", "2026-12-31")).toMatch(/whole term/);
        expect(freeMonthsProblem(1, "2026-01-01", "2026-12-31")).toBeNull();
    });
});

describe("activation, notice and end", () => {
    const c = { startDate: "2026-02-01", endDate: "2027-01-31" };

    it("activates only from the start date, with a move-in between start and today", () => {
        expect(activationProblem(c, "2026-01-29", "2026-01-29")).toBe("This contract starts on 2026-02-01 (in 3 days) — activate it on or after that day");
        expect(activationProblem(c, "2026-02-05", "2026-01-31")).toMatch(/before the start date/);
        expect(activationProblem(c, "2026-02-05", "2026-02-06")).toMatch(/future/);
        expect(activationProblem(c, "2026-02-05", "2026-02-03")).toBeNull();
        expect(activationProblem(c, "2026-02-01", "2026-02-01")).toBeNull();
    });

    it("checks a notice", () => {
        expect(noticeProblem("2026-06-02", "2026-08-31", "2026-06-01", c)).toMatch(/future/);
        expect(noticeProblem("2026-06-01", "2026-06-01", "2026-06-01", c)).toMatch(/after the notice date/);
        expect(noticeProblem("2026-06-01", "2027-02-28", "2026-06-01", c)).toMatch(/renew it instead/);
        expect(noticeProblem("2026-06-01", "2026-08-31", "2026-06-01", c)).toBeNull();
    });

    it("ends a contract only on a past day, and closes as expired only after the end", () => {
        expect(endDateProblem("2026-06-02", "2026-06-01", "2026-02-01", "terminate", c.endDate)).toMatch(/future/);
        expect(endDateProblem("2026-01-15", "2026-06-01", "2026-02-01", "terminate", c.endDate)).toMatch(/before the move-in/);
        expect(endDateProblem("2026-06-01", "2026-06-01", "2026-02-01", "terminate", c.endDate)).toBeNull();
        expect(endDateProblem("2026-06-01", "2026-06-01", "2026-02-01", "expire", c.endDate)).toMatch(/terminate it instead/);
        expect(endDateProblem("2027-01-31", "2027-02-02", "2026-02-01", "expire", c.endDate)).toBeNull();
    });
});
