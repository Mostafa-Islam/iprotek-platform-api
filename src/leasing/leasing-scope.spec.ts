/**
 * File: src/leasing/leasing-scope.spec.ts
 * Purpose: Checks the company-time-zone helpers of the Leasing module (viewing times): a local date + time → the instant,
 *          and back. Run: npm test
 */
import { localDateTime, zonedInstant } from "./leasing-scope.js";

describe("viewing times in the company time zone", () => {
    it("turns a Doha date + time into the instant and back", () => {
        const at = zonedInstant("2026-12-20", "17:30", "Asia/Qatar");
        expect(at.toISOString()).toBe("2026-12-20T14:30:00.000Z"); // Doha = UTC+3
        expect(localDateTime(at, "Asia/Qatar")).toEqual({ date: "2026-12-20", time: "17:30" });
    });

    it("keeps the local day across midnight UTC", () => {
        const at = zonedInstant("2026-12-21", "01:15", "Asia/Qatar");
        expect(at.toISOString()).toBe("2026-12-20T22:15:00.000Z");
        expect(localDateTime(at, "Asia/Qatar")).toEqual({ date: "2026-12-21", time: "01:15" });
    });
});
