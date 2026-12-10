/**
 * File: src/maintenance/assets/asset-rules.ts
 * Purpose: Asset warranty rule — the ONE copy (Maintenance module, pure, unit-tested in asset-rules.spec.ts).
 *          The API sends the result with every asset (list, detail, building / unit tabs); the front end only shows it.
 *          - warrantyDays  = days from the company's "today" to the expiry date (negative = expired), null = no date
 *          - warrantyState = "none" | "expired" | "soon" (≤ WARRANTY_SOON_DAYS days left) | "ok"
 *          - warrantyAlert = "soon" / "expired" for assets still in use (a DISPOSED asset never alerts), else null —
 *            used by the asset stats, the ?warranty= list filter and the dashboard ("warranties expiring")
 */

// Days before the expiry date that count as "expiring soon"
export const WARRANTY_SOON_DAYS = 30;

export type WarrantyState = "none" | "expired" | "soon" | "ok";

const DAY_MS = 24 * 60 * 60 * 1000;

// expiry and today are plain dates (UTC midnight, like @db.Date / SettingsService.companyToday)
export function warrantyInfo(expiry: Date | null, today: Date, status: string) {
    const warrantyDays = expiry ? Math.round((expiry.getTime() - today.getTime()) / DAY_MS) : null;
    const warrantyState: WarrantyState = warrantyDays === null ? "none" : warrantyDays < 0 ? "expired" : warrantyDays <= WARRANTY_SOON_DAYS ? "soon" : "ok";
    const warrantyAlert = status !== "DISPOSED" && (warrantyState === "soon" || warrantyState === "expired") ? warrantyState : null;
    return { warrantyDays, warrantyState, warrantyAlert };
}
