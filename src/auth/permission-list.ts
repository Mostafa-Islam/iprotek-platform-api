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
    users: {
        residents: ALL,
        // Personal documents (QID, passport, lease…) — apart from residents.view on purpose; edit = upload / details / delete
        "resident-documents": ["view", "edit"],
        staff: CRUD,
        admins: CRUD,
        roles: ["view", "create", "edit", "delete"],
        // Ratings of finished jobs (Step 43, core: work orders and service requests). view = the office list and report · edit = handle
        // a low rating · create = residents rate their own jobs
        ratings: ["view", "create", "edit"],
    },
    maintenance: {
        assets: CRUD,
        categories: ["view", "create", "edit", "delete"],
        "work-orders": ALL,
        "work-requests": ["view", "create", "approve"], // approve = review: approve / reject / convert
        ppm: ALL,
        "spare-parts": CRUD, // parts + stock movements + stores (Settings → Stores)
        vendors: CRUD,
        // Residents' "My appointments" (Step 35): see / confirm / ask to move the visits of their own unit.
        // The office books visits with work-orders.view / .edit — not with these.
        appointments: ["view", "edit"],
        // DLP tracking (Step 36): contractor periods per building, and the defects claimed under them.
        "dlp-periods": ["view", "create", "edit", "delete"],
        // create = report · edit = details, photos, send, inspection, rectified · approve = eligibility / override,
        // verify & close, reopen, convert to a work order (+ work-orders.create)
        defects: ALL,
    },
    // Facility Booking (Step 37). Office: view = facilities, bookings, closures, blocks · create = facilities, closures,
    // unit blocks, book on behalf of a resident · edit = facility rules / photos, office notes · delete = facilities,
    // closures, unit blocks · approve = approve / reject, cancel, completed / no-show, override the booking rules ·
    // export = the usage report. Residents use "bookings" (My Bookings: their own unit only).
    facilities: {
        facilities: ALL,
        bookings: ["view", "create"], // create = book for my unit + cancel my unit's booking before the cut-off
    },
    visitors: { visitors: ALL, vehicles: CRUD },
    patrolling: { patrols: ALL },
    // Leasing & Contracts (Step 38): enquiries, viewings, offers, tenant leases, owner management agreements, parties,
    // leasable unit data. approve = offer approval, contract activation, notice, termination / close as expired.
    // contract-documents = signed contracts, ID copies… (personal data: every open writes a DOWNLOAD audit row).
    leasing: {
        leasing: ALL,
        "contract-documents": ["view", "edit"],
        // Rent schedule, payments, cheques, deposits (Step 39). create = receive money / cheques · edit = cheque steps, ask for a
        // refund, pay it out · approve = void, waive, forfeit, approve refunds
        rent: ["view", "create", "edit", "approve", "export"],
        // Owner invoices, statements, remittances, agents' commissions (Step 40). create = generate invoices, record payments
        // and remittances · edit = draft lines, cancel a draft, pay a commission · approve = issue, void, approve / cancel commissions
        "owner-billing": ["view", "create", "edit", "approve", "export"],
    },
    // Communication (Step 42). Office: view / create / edit (drafts) / delete (drafts) · approve = publish, archive, send, schedule,
    // cancel an event, and change something residents already see · events.export = the attendee list.
    // Residents use "community" (their own feed and inbox): view = read, edit = answer an event.
    communication: {
        announcements: ["view", "create", "edit", "delete", "approve"],
        newsletters: ["view", "create", "edit", "delete", "approve"],
        events: ALL,
        community: ["view", "edit"],
    },
    // Resident Services (Step 43). services = the catalogue · service-requests: create = for a resident, edit = start / done / photos /
    // notes, approve = approve / reject / assign / charge / cancel · inspections = move-in / move-out forms (personal data): create =
    // by hand, edit = fill in, sign, use damages, approve = close without the resident's signature, cancel.
    // Residents use "my-services" (order, cancel) and "my-inspections" (their closed forms).
    services: {
        services: ["view", "create", "edit", "delete"],
        "service-requests": ["view", "create", "edit", "approve"],
        "my-services": ["view", "create"],
        inspections: ["view", "create", "edit", "approve"],
        "my-inspections": ["view"],
    },
    // Privileges (Step 44). privileges = tiers, cards, partners, offers, redemptions: create / edit / delete, edit = also give, cancel
    // and renew cards and make a new partner link, export = the reports · classes: edit = also attendees, attendance, cancel a date,
    // export = the attendee list. Residents use "my-privileges": view = card, offers, classes, create = book / cancel a seat.
    privileges: {
        privileges: CRUD,
        classes: CRUD,
        "my-privileges": ["view", "create"],
    },
    // Assistant (Step 44): the AI chat. assistant: view = knowledge, usage numbers, edit = knowledge · assistant-transcripts = read the
    // residents' conversations (personal data, every opening is audited). Residents use "my-assistant": create = write a message.
    assistant: {
        assistant: ["view", "edit"],
        "assistant-transcripts": ["view"],
        "my-assistant": ["view", "create"],
    },
    // WhatsApp (Step 44): the inbox and the message log (personal data); edit = reply as the office
    whatsapp: { whatsapp: ["view", "edit"] },
    reports: { reports: ["view", "export"] },
    audit: { "audit-log": ["view", "export"] },
    settings: {
        settings: ["view", "edit"],
        // Emails sent by the platform (Step 41) — addresses are personal data; edit = send again
        "email-log": ["view", "edit"],
    },
};

// Flat list: ["buildings.view", "buildings.create", …]
export const ALL_PERMISSIONS: string[] = Object.values(PERMISSION_FEATURES).flatMap((features) =>
    Object.entries(features).flatMap(([feature, actions]) => actions.map((a) => `${feature}.${a}`)),
);

// Permissions to personal data (ID copies, contracts, email addresses): never given by an "every *.view" rule of a
// default role (the Auditor) — only on purpose. Support visits still get them (supportPermissions).
export const PERSONAL_DATA_PERMISSIONS: readonly string[] = [
    "resident-documents.view",
    "resident-documents.edit",
    "contract-documents.view", // Step 38: signed contracts, ID copies of contract parties
    "contract-documents.edit",
    "email-log.view", // Step 41: who got which email
    "email-log.edit",
    "inspections.view", // Step 43: signatures and photos of homes
    "inspections.create",
    "inspections.edit",
    "inspections.approve",
    "assistant-transcripts.view", // Step 44: what residents wrote to the assistant
    "whatsapp.view", // Step 44: phone numbers and messages
    "whatsapp.edit",
];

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
