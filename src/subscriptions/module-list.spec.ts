/**
 * File: src/subscriptions/module-list.spec.ts
 * Purpose: Unit tests of isModuleActive(): on / off, start date, expiry date (last day included).
 */
import { isModuleActive, moduleLabel } from "./module-list.js";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const today = day("2026-12-08");

describe("isModuleActive", () => {
    it("is off when disabled, whatever the dates", () => {
        expect(isModuleActive({ enabled: false, startsAt: null, expiresAt: null }, today)).toBe(false);
    });

    it("is on when enabled without dates", () => {
        expect(isModuleActive({ enabled: true, startsAt: null, expiresAt: null }, today)).toBe(true);
    });

    it("starts on its start date", () => {
        expect(isModuleActive({ enabled: true, startsAt: day("2026-12-09"), expiresAt: null }, today)).toBe(false);
        expect(isModuleActive({ enabled: true, startsAt: day("2026-12-08"), expiresAt: null }, today)).toBe(true);
    });

    it("includes the expiry day and is off the day after", () => {
        expect(isModuleActive({ enabled: true, startsAt: null, expiresAt: day("2026-12-08") }, today)).toBe(true);
        expect(isModuleActive({ enabled: true, startsAt: null, expiresAt: day("2026-12-07") }, today)).toBe(false);
    });

    it("labels modules for the 403 message", () => {
        expect(moduleLabel("maintenance")).toBe("Asset & Maintenance");
    });
});
