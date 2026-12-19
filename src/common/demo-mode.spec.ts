/**
 * File: src/common/demo-mode.spec.ts
 * Purpose: Unit tests of the demo switch: only "on" turns it on, and it forces the fake provider.
 */
import { describe, expect, it } from "vitest";
import { demoSafe, isDemoMode } from "./demo-mode.js";

describe("demo mode", () => {
    // Only the word "on" (any case) switches it on
    it("reads DEMO_MODE", () => {
        expect(isDemoMode({ DEMO_MODE: "on" })).toBe(true);
        expect(isDemoMode({ DEMO_MODE: " ON " })).toBe(true);
        expect(isDemoMode({ DEMO_MODE: "off" })).toBe(false);
        expect(isDemoMode({})).toBe(false);
    });

    // A real provider becomes "fake" in demo mode and stays as it is otherwise
    it("forces the fake provider", () => {
        const settings = { provider: "anthropic", model: "x" };
        expect(demoSafe(settings, { DEMO_MODE: "on" })).toEqual({ provider: "fake", model: "x" });
        expect(demoSafe(settings, {})).toBe(settings);
    });
});
