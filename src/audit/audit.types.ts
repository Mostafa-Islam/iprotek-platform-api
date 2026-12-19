/**
 * File: src/audit/audit.types.ts
 * Purpose: Shapes used by AuditService.log() and its callers (core and modules).
 */
import type { AuditAction, AuditActorType } from "../generated/prisma/client.js";
import type { PlaceIds } from "./audit-labels.js";
import type { AuditChanges } from "./audit-redact.js";

// Who made the change
export type AuditActor = {
    type: AuditActorType;
    id: string | null; // user id (null = System)
    name: string;
    supportSessionId?: string | null; // SUPPORT: the visit
};

// Automation (PPM scheduler, automatic stock returns): always passed explicitly — there is no request
export const SYSTEM_ACTOR: AuditActor = { type: "SYSTEM", id: null, name: "System" };

// One audit row to write
export type AuditEntry = {
    action: AuditAction;
    entityType: string; // see AUDIT_ENTITY below (front end: features/audit-log/labels.ts)
    entityId?: string | null;
    entityCode?: string | null; // readable code: WO-000123, AST-00001, the building code, the unit number…
    summary: string; // one short sentence, e.g. "Changed status Open → In Progress"
    changes?: AuditChanges | null; // redacted by AuditService
    companyId?: string; // default: the token's company (platform routes must pass it)
    // Places this change touched (Step 31): place-bound records (units, levels, buildings, residents, assets, work
    // orders) pass where they are — a move passes BOTH the old and the new place, so it shows on both histories
    places?: PlaceIds[];
    actor?: AuditActor; // default: the logged-in user of this request
};

// Entity types written today (a module may add its own — they are plain strings, CLAUDE.md §3.1)
export const AUDIT_ENTITY = {
    building: "building",
    level: "level",
    unit: "unit",
    resident: "resident",
    staff: "staff",
    admin: "admin",
    role: "role",
    setting: "setting",
    company: "company",
    supportVisit: "support-visit",
    user: "user", // logins
    import: "import",
    category: "category",
    asset: "asset",
    workOrder: "work-order",
    workRequest: "work-request",
    ppmPlan: "ppm-plan",
    vendor: "vendor",
    store: "store",
    part: "part",
    dlpPeriod: "dlp-period", // Step 36
    defect: "defect",
    facility: "facility", // Step 37
    facilityBooking: "facility-booking",
    facilityClosure: "facility-closure",
    facilityUnitBlock: "facility-unit-block",
    leasableUnit: "leasable-unit", // Step 38 (leasing data of a unit)
    leaseParty: "lease-party",
    leaseEnquiry: "lease-enquiry",
    leaseOffer: "lease-offer",
    contract: "contract", // tenant leases + owner management agreements
    rentPayment: "rent-payment", // Step 39 (entityCode = the receipt)
    rentCheque: "rent-cheque", // entityCode = the cheque number
    leaseDeposit: "lease-deposit", // booking / security deposits (entityCode = the offer / lease)
    ownerInvoice: "owner-invoice", // Step 40 (also its payments and the remittance to the owner)
    commission: "commission",
    email: "email", // Step 41 (the outbox)
    ownerReport: "owner-report", // monthly owner reports (entityCode = the agreement)
    announcement: "announcement", // Step 42 (Communication: titles in the summary, no codes)
    newsletter: "newsletter", // newsletters and memos; sending = ONE row with the number of recipients
    communityEvent: "community-event", // events for residents, also the residents' answers
    rating: "rating", // Step 43 (entityCode = the rated job)
    service: "service", // Resident Services: the catalogue
    serviceRequest: "service-request",
    inspection: "inspection", // move-in / move-out forms
    secret: "secret", // Step 44: a key of an external service was set / removed (never the value)
    notificationSetting: "notification-setting", // a person's own notification choices and devices
    privilegeTier: "privilege-tier",
    privilegeCard: "privilege-card", // entityCode = PRV-000001
    privilegePartner: "privilege-partner",
    privilegeOffer: "privilege-offer", // also its redemptions
    communityClass: "community-class", // also its dates, bookings and attendance
    knowledge: "knowledge", // what the assistant may answer from
    assistantConversation: "assistant-conversation", // opened transcripts (DOWNLOAD), hand-offs
    whatsAppContact: "whatsapp-contact", // office replies, opened conversations
    auditLog: "audit-log", // exports of the log itself
    report: "report", // report exports (entityCode = the report key)
    history: "history", // unit / building history exports (entityCode = the unit number / building code)
} as const;
