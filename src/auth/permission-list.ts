/**
 * File: src/auth/permission-list.ts
 * Purpose: Every permission that exists, "<feature>.<action>" (e.g. "buildings.view"), on the API side.
 *          ⚠ MIRROR of MODULE_FEATURES in the front end's config/modules.ts:
 *          when adding or renaming a permission, update BOTH files in the same step (CLAUDE.md §6.8).
 *          Used to reject unknown permission names on roles (400) and to build the default roles.
 *          src/roles/default-roles.spec.ts fails if a default role uses a name missing here.
 */

// Same action sets as the front end
const CRUD = ["view", "create", "edit", "delete", "export"] as const;
const ALL = ["view", "create", "edit", "delete", "approve", "export"] as const;

// Module key → its features and the actions each one supports (same order as config/modules.ts)
export const PERMISSION_FEATURES: Record<string, Record<string, readonly string[]>> = {
    locations: { buildings: CRUD, levels: CRUD, units: CRUD },
    users: { residents: ALL, staff: CRUD, admins: CRUD, roles: ["view", "create", "edit", "delete"] },
    maintenance: {
        assets: CRUD,
        categories: ["view", "create", "edit", "delete"],
        "work-orders": ALL,
        "work-requests": ["view", "create", "approve"], // approve = review: approve / reject / convert
        ppm: ALL,
        "spare-parts": CRUD, // parts + stock movements + stores (Settings → Stores)
        vendors: CRUD,
    },
    visitors: { visitors: ALL, vehicles: CRUD },
    patrolling: { patrols: ALL },
    tenants: { leases: ALL, "tenant-requests": ALL },
    reports: { reports: ["view", "export"] },
    audit: { "audit-log": ["view", "export"] },
    settings: { settings: ["view", "edit"] },
};

// Flat list: ["buildings.view", "buildings.create", …]
export const ALL_PERMISSIONS: string[] = Object.values(PERMISSION_FEATURES).flatMap((features) =>
    Object.entries(features).flatMap(([feature, actions]) => actions.map((a) => `${feature}.${a}`)),
);

// "*" (everything) or a name from the list
export const isKnownPermission = (p: string) => p === "*" || ALL_PERMISSIONS.includes(p);

// Every permission of one feature: featurePermissions("assets") → ["assets.view", "assets.create", …]
export function featurePermissions(feature: string): string[] {
    return ALL_PERMISSIONS.filter((p) => p.startsWith(`${feature}.`));
}

// Every permission of one module: modulePermissions("maintenance")
export function modulePermissions(module: string): string[] {
    return Object.keys(PERMISSION_FEATURES[module] ?? {}).flatMap(featurePermissions);
}
