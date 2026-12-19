/**
 * File: src/privileges/partners/offer-rules.spec.ts
 * Purpose: Offer limits: dates, tiers, uses per resident.
 */
import { isRunning, offerProblem, type OfferRule, type PartnerRule } from "./offer-rules.js";

const today = "2026-12-17";
const partner: PartnerRule = { status: "ACTIVE", startsOn: "2026-01-01", endsOn: null };
const offer = (over: Partial<OfferRule> = {}): OfferRule => ({ status: "ACTIVE", startsOn: "2026-12-01", endsOn: "2026-12-31", maxPerResident: 2, tierIds: [], ...over });

describe("offerProblem", () => {
    it("allows up to the limit, then refuses", () => {
        expect(offerProblem(offer(), partner, "gold", 0, today)).toBeNull();
        expect(offerProblem(offer(), partner, "gold", 1, today)).toBeNull();
        expect(offerProblem(offer(), partner, "gold", 2, today)).toContain("2 times");
        expect(offerProblem(offer({ maxPerResident: 1 }), partner, "gold", 1, today)).toBe("This offer was already used");
        expect(offerProblem(offer({ maxPerResident: null }), partner, "gold", 500, today)).toBeNull();
    });

    it("is only for the chosen tiers (none = all)", () => {
        expect(offerProblem(offer({ tierIds: ["gold"] }), partner, "gold", 0, today)).toBeNull();
        expect(offerProblem(offer({ tierIds: ["gold"] }), partner, "silver", 0, today)).toContain("isn't for this card");
    });

    it("needs an active offer AND partner, the last day included", () => {
        expect(isRunning(offer({ endsOn: today }), today)).toBe(true);
        for (const bad of [offer({ endsOn: "2026-12-16" }), offer({ startsOn: "2026-12-18" }), offer({ status: "INACTIVE" })]) expect(offerProblem(bad, partner, "gold", 0, today)).toContain("isn't available");
        expect(offerProblem(offer(), { ...partner, endsOn: "2026-12-16" }, "gold", 0, today)).toContain("isn't available");
    });
});
