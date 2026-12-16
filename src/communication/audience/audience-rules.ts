/**
 * File: src/communication/audience/audience-rules.ts
 * Purpose: THE audience rules (Step 42), pure and unit-tested (audience-rules.spec.ts). One audience = the whole company, or
 *          chosen places (building / level / unit), narrowed by resident type.
 *          - inAudience(): is this resident (with the home they live in now) meant? Used live for announcements, events and their
 *            images, and once at send time for newsletters — the same rule everywhere
 *          - cleanTargets(): the same place twice, or a unit of a chosen building → kept once
 *          - scopeProblem(): an admin of some buildings can only address those buildings, never the whole company
 *          - RESIDENT_GROUPS: the three groups of the form → the resident types of the database (⚠ front features/communication/types.ts)
 */
import type { DataScope } from "../../auth/data-scope.js";

export type ResidentType = "owner" | "member" | "master_tenant" | "tenant_member";
export type Target = { buildingId: string; levelId: string | null; unitId: string | null };
export type AudienceShape = { wholeCompany: boolean; residentTypes: ResidentType[]; targets: Target[] };
// Where a resident lives now (their open stay)
export type Home = { type: ResidentType; buildingId: string; levelId: string; unitId: string };

export const RESIDENT_GROUPS = {
    OWNER: { label: "Owners", types: ["owner"] },
    TENANT: { label: "Tenants", types: ["master_tenant"] },
    FAMILY: { label: "Family members", types: ["member", "tenant_member"] },
} as const satisfies Record<string, { label: string; types: readonly ResidentType[] }>;
export type ResidentGroup = keyof typeof RESIDENT_GROUPS;
export const RESIDENT_GROUP_KEYS = Object.keys(RESIDENT_GROUPS) as [ResidentGroup, ...ResidentGroup[]];

// Every group (or none) chosen = everybody → stored as an empty list
export const groupsToTypes = (groups: ResidentGroup[]): ResidentType[] =>
    new Set(groups).size === RESIDENT_GROUP_KEYS.length ? [] : RESIDENT_GROUP_KEYS.filter((g) => groups.includes(g)).flatMap((g) => [...RESIDENT_GROUPS[g].types]);
export const typesToGroups = (types: ResidentType[]): ResidentGroup[] =>
    types.length === 0 ? [] : RESIDENT_GROUP_KEYS.filter((g) => RESIDENT_GROUPS[g].types.some((t) => types.includes(t)));

const covers = (t: Target, place: Target | Home) => t.buildingId === place.buildingId && (!t.levelId || t.levelId === place.levelId) && (!t.unitId || t.unitId === place.unitId);

// No targets and not the whole company = nobody (never "everybody" by accident)
export function inAudience(audience: AudienceShape, home: Home): boolean {
    if (audience.residentTypes.length > 0 && !audience.residentTypes.includes(home.type)) return false;
    return audience.wholeCompany || audience.targets.some((t) => covers(t, home));
}

// Drops places that another chosen place already covers (the first of two equal ones stays). Keys, not pairs: 1,000 units are fine
export function cleanTargets(targets: Target[]): Target[] {
    const key = (t: Target) => `${t.buildingId}|${t.levelId ?? ""}|${t.unitId ?? ""}`;
    const all = new Set(targets.map(key));
    const unique = [...new Map(targets.map((t) => [key(t), t])).values()];
    return unique.filter((t) => {
        if (!t.levelId) return true; // a whole building
        if (all.has(`${t.buildingId}||`)) return false;
        return !t.unitId || !all.has(`${t.buildingId}|${t.levelId}|`);
    });
}

// May this user address this audience? null = yes
export function scopeProblem(scope: DataScope, audience: Pick<AudienceShape, "wholeCompany" | "targets">): string | null {
    if (scope.kind === "all") return null;
    if (scope.kind === "own") return "Your role can't write to residents";
    if (audience.wholeCompany) return "You can only write to your own buildings — choose them";
    return audience.targets.every((t) => scope.buildingIds.includes(t.buildingId)) ? null : "You can only write to your own buildings";
}
