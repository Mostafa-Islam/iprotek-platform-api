/**
 * File: src/maintenance/dlp-periods/dlp-rules.spec.ts
 * Purpose: Checks THE DLP period rules: state and alert (upcoming / active / ending ≤ 60 days / ended / closed),
 *          coverage (whole building, chosen levels, chosen units) and the default end date (handover + N months).
 *          Run: npm test
 */
import { coversPlace, dayText, defaultEndDate, dlpInfo, DLP_ENDING_SOON_DAYS } from "./dlp-rules.js";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const period = (endDate: string, status = "ACTIVE", handoverDate = "2026-01-01") => ({ handoverDate: d(handoverDate), endDate: d(endDate), status });

describe("dlpInfo", () => {
    const today = d("2026-12-12");

    it("is active with more than 60 days left", () => {
        expect(dlpInfo(period("2027-03-01"), today)).toEqual({ daysLeft: 79, dlpState: "active", dlpAlert: null });
    });

    it("alerts 'ending' from 60 days left down to the last day", () => {
        expect(DLP_ENDING_SOON_DAYS).toBe(60);
        expect(dlpInfo(period("2027-02-10"), today)).toMatchObject({ daysLeft: 60, dlpState: "ending", dlpAlert: "ending" });
        expect(dlpInfo(period("2027-02-11"), today)).toMatchObject({ daysLeft: 61, dlpState: "active", dlpAlert: null });
        expect(dlpInfo(period("2026-12-12"), today)).toMatchObject({ daysLeft: 0, dlpState: "ending" });
    });

    it("alerts 'ended' when an ACTIVE period is past its end date (close it)", () => {
        expect(dlpInfo(period("2026-12-11"), today)).toEqual({ daysLeft: -1, dlpState: "ended", dlpAlert: "ended" });
    });

    it("never alerts for a CLOSED period", () => {
        expect(dlpInfo(period("2026-12-20", "CLOSED"), today)).toEqual({ daysLeft: null, dlpState: "closed", dlpAlert: null });
    });

    it("is 'upcoming' before the handover date", () => {
        expect(dlpInfo(period("2028-01-01", "ACTIVE", "2027-01-01"), today)).toMatchObject({ dlpState: "upcoming", dlpAlert: null });
    });
});

describe("coversPlace", () => {
    const whole = { buildingId: "b1", levelIds: [], unitIds: [] };

    it("covers every place of the building (incl. common areas) when nothing was chosen", () => {
        expect(coversPlace(whole, { buildingId: "b1" })).toBe(true);
        expect(coversPlace(whole, { buildingId: "b1", levelId: "l1", unitId: "u1" })).toBe(true);
        expect(coversPlace(whole, { buildingId: "b2", levelId: "l1" })).toBe(false);
    });

    it("covers every unit on a chosen level, and chosen units", () => {
        const some = { buildingId: "b1", levelIds: ["l1"], unitIds: ["u9"] };
        expect(coversPlace(some, { buildingId: "b1", levelId: "l1", unitId: "u1" })).toBe(true);
        expect(coversPlace(some, { buildingId: "b1", levelId: "l2", unitId: "u9" })).toBe(true);
        expect(coversPlace(some, { buildingId: "b1", levelId: "l2", unitId: "u2" })).toBe(false);
    });

    it("doesn't cover the building itself (no level) when only levels / units were chosen", () => {
        expect(coversPlace({ buildingId: "b1", levelIds: ["l1"], unitIds: [] }, { buildingId: "b1" })).toBe(false);
    });
});

describe("defaultEndDate", () => {
    it("adds whole months and keeps the day", () => {
        expect(defaultEndDate(d("2026-03-15"), 12)).toEqual(d("2027-03-15"));
        expect(defaultEndDate(d("2026-03-15"), 24)).toEqual(d("2028-03-15"));
    });

    it("uses the last day of a shorter month", () => {
        expect(defaultEndDate(d("2026-01-31"), 1)).toEqual(d("2026-02-28"));
        expect(defaultEndDate(d("2027-02-28"), 12)).toEqual(d("2028-02-28"));
        expect(defaultEndDate(d("2028-02-29"), 12)).toEqual(d("2029-02-28"));
    });

    it("writes dates like the front end", () => {
        expect(dayText(d("2026-10-02"))).toBe("02 Oct 2026");
    });
});
