/**
 * File: src/subscriptions/module-list.ts
 * Purpose: Which modules a company can have. Core modules are always on (no CompanyModule row);
 *          sellable modules are on only with an active CompanyModule row (Super Admin portal).
 *          ⚠ Same keys as the front end config/modules.ts (MODULES, CORE_MODULES): change both (CLAUDE.md §6.8).
 *          A module that becomes sellable later and is already used by companies needs a data step in its
 *          migration (insert enabled rows), like the Step 26 migration did for "maintenance".
 *          isModuleActive() is pure → unit-tested in module-list.spec.ts.
 */

// Always on for every company
export const CORE_MODULES = ["locations", "users", "settings", "reports", "audit"] as const;

// Sold per company; "built: false" = shown as "Coming soon" and can't be turned on yet
export const SELLABLE_MODULES = [
    { key: "maintenance", label: "Asset & Maintenance", built: true },
    { key: "facilities", label: "Facility Booking", built: true }, // Step 37 — no company used it before, so no data step
    { key: "visitors", label: "Visitor Management", built: false },
    { key: "patrolling", label: "Patrolling", built: false },
    // Step 38 — replaced the "tenants" placeholder (never built); the migration removed its permissions from roles.
    // No company used it before, so no data step for CompanyModule rows.
    { key: "leasing", label: "Leasing & Contracts", built: true },
    { key: "communication", label: "Communication", built: true }, // Step 42 — no company used it before, so no data step
    { key: "services", label: "Resident Services", built: true }, // Step 43 — no company used it before, so no data step
    { key: "privileges", label: "Privileges & Classes", built: true }, // Step 44 — new, so no data step (also the two below)
    { key: "assistant", label: "AI Assistant", built: true },
    { key: "whatsapp", label: "WhatsApp", built: true },
] as const;

export type SellableModule = (typeof SELLABLE_MODULES)[number]["key"];
export const SELLABLE_KEYS: readonly string[] = SELLABLE_MODULES.map((m) => m.key);

// "maintenance" → "Asset & Maintenance" (unknown keys as they are)
export const moduleLabel = (key: string) => SELLABLE_MODULES.find((m) => m.key === key)?.label ?? key;

// A row as stored: on/off and optional dates (UTC-midnight dates, like Prisma @db.Date)
export type ModuleRow = { enabled: boolean; startsAt: Date | null; expiresAt: Date | null };

// Active on "today" (company time zone, UTC midnight): enabled, started, not expired (expiry day included)
export function isModuleActive(row: ModuleRow, today: Date): boolean {
    if (!row.enabled) return false;
    if (row.startsAt && row.startsAt.getTime() > today.getTime()) return false;
    if (row.expiresAt && row.expiresAt.getTime() < today.getTime()) return false;
    return true;
}
