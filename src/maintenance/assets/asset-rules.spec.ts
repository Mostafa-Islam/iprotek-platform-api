/**
 * File: src/maintenance/assets/asset-rules.spec.ts
 * Purpose: Unit tests of the warranty rule (days left, state, alert for assets in use).
 */
import { warrantyInfo, WARRANTY_SOON_DAYS } from "./asset-rules.js";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const today = day("2026-12-10");

describe("warrantyInfo", () => {
    it("has no state without an expiry date", () => {
        expect(warrantyInfo(null, today, "ACTIVE")).toEqual({ warrantyDays: null, warrantyState: "none", warrantyAlert: null });
    });

    it("is 'soon' up to and including the last day of the window, 'ok' after", () => {
        expect(warrantyInfo(day("2026-12-10"), today, "ACTIVE")).toMatchObject({ warrantyDays: 0, warrantyState: "soon", warrantyAlert: "soon" });
        expect(warrantyInfo(day("2027-01-09"), today, "ACTIVE")).toMatchObject({ warrantyDays: WARRANTY_SOON_DAYS, warrantyState: "soon" });
        expect(warrantyInfo(day("2027-01-10"), today, "ACTIVE")).toMatchObject({ warrantyDays: 31, warrantyState: "ok", warrantyAlert: null });
    });

    it("is expired from the day after the expiry date", () => {
        expect(warrantyInfo(day("2026-12-09"), today, "UNDER_MAINTENANCE")).toMatchObject({ warrantyDays: -1, warrantyState: "expired", warrantyAlert: "expired" });
    });

    it("never alerts for a disposed asset (the state is still shown)", () => {
        expect(warrantyInfo(day("2026-12-20"), today, "DISPOSED")).toMatchObject({ warrantyState: "soon", warrantyAlert: null });
    });
});
