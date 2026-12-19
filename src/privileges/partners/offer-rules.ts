/**
 * File: src/privileges/partners/offer-rules.ts
 * Purpose: May this card use this offer now? (Step 44), pure and unit-tested (offer-rules.spec.ts). The resident's app, the partner's
 *          page and the confirm step all ask offerProblem(); the confirm step asks again after locking the offer.
 */
export type OfferRule = { status: string; startsOn: string; endsOn: string | null; maxPerResident: number | null; tierIds: string[] };
export type PartnerRule = { status: string; startsOn: string; endsOn: string | null };

// Inside its dates (the last day included) and active
export const isRunning = (x: PartnerRule, today: string) => x.status === "ACTIVE" && x.startsOn <= today && (x.endsOn === null || x.endsOn >= today);

// null = allowed. used = how often this RESIDENT used it (also with an older card)
export function offerProblem(offer: OfferRule, partner: PartnerRule, tierId: string, used: number, today: string): string | null {
    if (!isRunning(partner, today) || !isRunning(offer, today)) return "This offer isn't available now";
    if (offer.tierIds.length && !offer.tierIds.includes(tierId)) return "This offer isn't for this card";
    if (offer.maxPerResident !== null && used >= offer.maxPerResident) return offer.maxPerResident === 1 ? "This offer was already used" : `This offer was already used ${used} times (the limit)`;
    return null;
}
