/**
 * File: src/residents/documents/document-rules.spec.ts
 * Purpose: Unit tests of THE resident document expiry rule: which kinds expire, the 30-day "soon" edge, the newest
 *          expiry per kind counts (a renewed QID clears the alert), only current residents alert.
 *          Run: npm test
 */
import { documentExpiry, DOCUMENT_SOON_DAYS, residentAlerts, withExpiry, type ExpiryInput } from "./document-rules.js";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const TODAY = day("2026-12-12");

describe("documentExpiry", () => {
    it("gives expired / soon / ok by days left (30 days = still soon)", () => {
        expect(documentExpiry("QID", day("2026-12-11"), TODAY)).toEqual({ expiryDays: -1, expiryState: "expired" });
        expect(documentExpiry("QID", TODAY, TODAY)).toEqual({ expiryDays: 0, expiryState: "soon" });
        expect(documentExpiry("PASSPORT", day("2027-01-11"), TODAY)).toEqual({ expiryDays: DOCUMENT_SOON_DAYS, expiryState: "soon" });
        expect(documentExpiry("LEASE_CONTRACT", day("2027-01-12"), TODAY)).toEqual({ expiryDays: 31, expiryState: "ok" });
    });

    it("has no state without a date or for kinds without an expiry rule", () => {
        expect(documentExpiry("QID", null, TODAY).expiryState).toBe("none");
        expect(documentExpiry("OWNERSHIP_DEED", day("2026-01-01"), TODAY)).toEqual({ expiryDays: null, expiryState: "none" });
        expect(documentExpiry("TENANCY_REGISTRATION", day("2026-01-01"), TODAY).expiryState).toBe("none");
        expect(documentExpiry("OTHER", day("2026-01-01"), TODAY).expiryState).toBe("none");
    });
});

describe("withExpiry / residentAlerts", () => {
    const oldQid: ExpiryInput = { id: "q1", kind: "QID", expiryDate: day("2026-11-01") }; // expired
    const newQid: ExpiryInput = { id: "q2", kind: "QID", expiryDate: day("2029-11-01") }; // renewed
    const passport: ExpiryInput = { id: "p1", kind: "PASSPORT", expiryDate: day("2026-12-20") }; // soon

    it("counts only the newest expiry per kind (a renewed QID clears the old alert)", () => {
        const rows = withExpiry([oldQid, newQid, passport], TODAY, "ACTIVE");
        expect(rows.find((r) => r.id === "q1")).toMatchObject({ expiryState: "expired", alert: null, superseded: true });
        expect(rows.find((r) => r.id === "q2")).toMatchObject({ expiryState: "ok", alert: null, superseded: false });
        expect(rows.find((r) => r.id === "p1")).toMatchObject({ alert: "soon", superseded: false });
        expect(residentAlerts([oldQid, newQid, passport], TODAY, "ACTIVE")).toEqual({ expiring: 1, expired: 0 });
    });

    it("alerts on the only QID when it expired", () => {
        expect(residentAlerts([oldQid, passport], TODAY, "PENDING")).toEqual({ expiring: 1, expired: 1 });
    });

    it("never alerts for a moved-out resident", () => {
        expect(residentAlerts([oldQid, passport], TODAY, "INACTIVE")).toEqual({ expiring: 0, expired: 0 });
        expect(withExpiry([oldQid], TODAY, "INACTIVE")[0]).toMatchObject({ expiryState: "expired", alert: null });
    });

    it("ignores documents without an expiry date or rule", () => {
        const deed: ExpiryInput = { id: "d1", kind: "OWNERSHIP_DEED", expiryDate: day("2020-01-01") };
        const noDate: ExpiryInput = { id: "q3", kind: "QID", expiryDate: null };
        expect(residentAlerts([deed, noDate], TODAY, "ACTIVE")).toEqual({ expiring: 0, expired: 0 });
        expect(withExpiry([deed], TODAY, "ACTIVE")[0].superseded).toBe(false);
    });
});
