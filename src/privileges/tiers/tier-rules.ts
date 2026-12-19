/**
 * File: src/privileges/tiers/tier-rules.ts
 * Purpose: THE rules of card tiers (Step 44), pure and unit-tested (tier-rules.spec.ts):
 *          - matches(): an automatic tier fits when EVERY filled-in rule fits (resident type, building, yearly rent)
 *          - pickTier(): the highest rank among the fitting ones
 *          - validUntil(): N months, last day included · cardState(): valid / expired / ended
 */
import type { ResidentType } from "../../generated/prisma/client.js";

export type TierRule = { id: string; rank: number; status: string; automatic: boolean; autoTypes: ResidentType[]; autoBuildingIds: string[]; autoMinRent: number | null; validMonths: number };

// yearlyRent: null = no active lease, or the company has no Leasing module
export type Holder = { type: ResidentType; buildingId: string; yearlyRent: number | null };

export function matches(tier: TierRule, holder: Holder): boolean {
    if (!tier.automatic || tier.status !== "ACTIVE") return false;
    if (tier.autoTypes.length && !tier.autoTypes.includes(holder.type)) return false;
    if (tier.autoBuildingIds.length && !tier.autoBuildingIds.includes(holder.buildingId)) return false;
    if (tier.autoMinRent !== null && (holder.yearlyRent === null || holder.yearlyRent < tier.autoMinRent)) return false;
    return true;
}

export function pickTier<T extends TierRule>(tiers: T[], holder: Holder): T | null {
    return tiers.filter((t) => matches(t, holder)).reduce<T | null>((best, t) => (!best || t.rank > best.rank ? t : best), null);
}

// "2026-12-17" + 12 months → "2027-12-16" (the last day included); the 31st + 1 month ends on the last day of a short month
export function validUntil(from: string, months: number): string {
    const [y, m, d] = from.split("-").map(Number);
    const lastOfMonth = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
    const end = new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastOfMonth)));
    end.setUTCDate(end.getUTCDate() - 1);
    return end.toISOString().slice(0, 10);
}

export type CardState = "valid" | "expired" | "ended";

export function cardState(card: { validUntil: string; endedAt: Date | null }, today: string): CardState {
    if (card.endedAt) return "ended";
    return card.validUntil < today ? "expired" : "valid";
}
