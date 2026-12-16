/**
 * File: src/roles/default-roles.ts
 * Purpose: The 4 roles every company starts with, in ONE place:
 *          the seed uses it for IMS now; the Super Admin "create company" will reuse it later.
 *          - Full Access Administrator (locked, "*", scope all) — the only one that can edit settings
 *          - Partial Access Admin (scope all): view locations + people + settings, all maintenance (incl. spare parts, vendors),
 *            reports (view + export), resident documents (view + edit)
 *          - Technician (scope own): work orders view / edit (incl. issuing parts to their work orders),
 *            assets / PPM / spare-parts view, send work requests, report defects and see the ones they reported (Step 36)
 *          - Auditor (scope all): every *.view and *.export EXCEPT personal documents (PERSONAL_DATA_PERMISSIONS)
 *          - Requester (scope own): send work requests and see only their own (residents' logins), and
 *            "My appointments" (appointments.view / .edit: visits of their own unit, Step 35), and
 *            "My Bookings" (bookings.view / .create: facility bookings of their own unit, Step 37), and the residents' side of
 *            Communication (community.view / .edit: announcements, Messages, answering events, Step 42)
 *          - Partial Access Admin also runs Facility Booking (every facilities.* permission, Step 37) and
 *            Leasing & Contracts (every leasing.* + contract-documents.*, Step 38); Requester / Technician get no leasing;
 *            and the Email log (email-log.*, Step 41 — personal data, never the Auditor)
 *          Names come from src/auth/permission-list.ts (default-roles.spec.ts checks it).
 *          "own" = work orders assigned to my staff record / work requests I sent (src/auth/data-scope.ts).
 */
import type { DataScope, Prisma } from "../generated/prisma/client.js";
import { ALL_PERMISSIONS, modulePermissions, PERSONAL_DATA_PERMISSIONS } from "../auth/permission-list.js";

export type DefaultRole = {
    name: string;
    description: string;
    scope: DataScope;
    locked: boolean;
    permissions: string[];
};

// Only the ".view" names of a list
const viewsOf = (permissions: string[]) => permissions.filter((p) => p.endsWith(".view"));

export const DEFAULT_ROLES: DefaultRole[] = [
    {
        name: "Full Access Administrator",
        description: "Full system access with all administrative privileges",
        scope: "all",
        locked: true,
        permissions: ["*"],
    },
    {
        name: "Partial Access Admin",
        description: "Views locations, people and settings; manages all asset & maintenance work",
        scope: "all",
        locked: false,
        permissions: [
            ...viewsOf(modulePermissions("locations")),
            ...viewsOf(modulePermissions("users")), // includes resident-documents.view
            "resident-documents.edit", // upload / edit / delete resident documents
            "settings.view",
            "email-log.view", // emails sent to owners and tenants (Step 41)
            "email-log.edit", // … send one again
            ...modulePermissions("maintenance"), // includes categories.*
            ...modulePermissions("facilities"), // Facility Booking (Step 37): facilities.* (+ bookings.*, harmless: not a resident → empty)
            ...modulePermissions("leasing"), // Leasing & Contracts (Step 38): leasing.* + contract-documents.*
            ...modulePermissions("communication"), // Communication (Step 42): announcements, newsletters, events (+ community.*, harmless: not a resident → empty)
            "reports.view",
            "reports.export",
        ],
    },
    {
        name: "Technician",
        description: "Works on the work orders assigned to them",
        scope: "own",
        locked: false,
        permissions: ["work-orders.view", "work-orders.edit", "assets.view", "ppm.view", "spare-parts.view", "work-requests.view", "work-requests.create", "defects.view", "defects.create"],
    },
    {
        name: "Auditor",
        description: "Read-only access to everything, with export",
        scope: "all",
        locked: false,
        // Every view / export, but never personal documents (ID copies, contracts) — those only on purpose
        permissions: ALL_PERMISSIONS.filter(
            (p) => (p.endsWith(".view") || p.endsWith(".export")) && !PERSONAL_DATA_PERMISSIONS.includes(p),
        ),
    },
    {
        name: "Requester",
        description: "Residents and others who report problems: sends work requests and sees only their own",
        scope: "own",
        locked: false,
        permissions: ["work-requests.view", "work-requests.create", "appointments.view", "appointments.edit", "bookings.view", "bookings.create", "community.view", "community.edit"],
    },
];

// Creates the default roles for one company; returns the Full Access role (for the first admin).
// "db" = the Prisma client or a transaction.
export async function createDefaultRoles(db: Prisma.TransactionClient, companyId: string) {
    const created = [];
    for (const role of DEFAULT_ROLES) {
        created.push(await db.role.create({ data: { ...role, companyId } }));
    }
    return created[0];
}

// Names used by default roles that are NOT in permission-list.ts (should always be empty)
export function unknownDefaultPermissions(): string[] {
    return DEFAULT_ROLES.flatMap((r) => r.permissions).filter((p) => p !== "*" && !ALL_PERMISSIONS.includes(p));
}
