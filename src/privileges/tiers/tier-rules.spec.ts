/**
 * File: src/privileges/tiers/tier-rules.spec.ts
 * Purpose: Who gets which tier by itself, card dates.
 */
import { cardState, matches, pickTier, validUntil, type Holder, type TierRule } from "./tier-rules.js";

const tier = (over: Partial<TierRule>): TierRule => ({ id: "t", rank: 1, status: "ACTIVE", automatic: true, autoTypes: [], autoBuildingIds: [], autoMinRent: null, validMonths: 12, ...over });
const tenant: Holder = { type: "master_tenant", buildingId: "b1", yearlyRent: 120_000 };

describe("automatic tiers", () => {
    it("without rules fit everybody; by-hand and inactive tiers fit nobody", () => {
        expect(matches(tier({}), tenant)).toBe(true);
        expect(matches(tier({ automatic: false }), tenant)).toBe(false);
        expect(matches(tier({ status: "INACTIVE" }), tenant)).toBe(false);
    });

    it("need every filled-in rule", () => {
        expect(matches(tier({ autoTypes: ["owner"] }), tenant)).toBe(false);
        expect(matches(tier({ autoTypes: ["owner", "master_tenant"], autoBuildingIds: ["b1"] }), tenant)).toBe(true);
        expect(matches(tier({ autoTypes: ["master_tenant"], autoBuildingIds: ["b2"] }), tenant)).toBe(false);
    });

    it("compare the yearly rent; no lease never reaches a rent rule", () => {
        expect(matches(tier({ autoMinRent: 120_000 }), tenant)).toBe(true);
        expect(matches(tier({ autoMinRent: 120_001 }), tenant)).toBe(false);
        expect(matches(tier({ autoMinRent: 1 }), { ...tenant, yearlyRent: null })).toBe(false);
    });

    it("give the highest rank that fits, or nothing", () => {
        const tiers = [tier({ id: "silver", rank: 1 }), tier({ id: "platinum", rank: 3, autoMinRent: 500_000 }), tier({ id: "gold", rank: 2, autoMinRent: 100_000 })];
        expect(pickTier(tiers, tenant)?.id).toBe("gold");
        expect(pickTier(tiers, { ...tenant, yearlyRent: null })?.id).toBe("silver");
        expect(pickTier([tier({ autoTypes: ["owner"] })], tenant)).toBeNull();
    });
});

describe("card dates", () => {
    it("last N months, the last day included", () => {
        expect(validUntil("2026-12-17", 12)).toBe("2027-12-16");
        expect(validUntil("2026-01-31", 1)).toBe("2026-02-27");
        expect(validUntil("2027-03-01", 12)).toBe("2028-02-29");
    });

    it("are valid on the last day, expired after it, ended wins", () => {
        expect(cardState({ validUntil: "2026-12-17", endedAt: null }, "2026-12-17")).toBe("valid");
        expect(cardState({ validUntil: "2026-12-16", endedAt: null }, "2026-12-17")).toBe("expired");
        expect(cardState({ validUntil: "2030-01-01", endedAt: new Date() }, "2026-12-17")).toBe("ended");
    });
});
