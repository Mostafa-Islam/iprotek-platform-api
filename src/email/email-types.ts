/**
 * File: src/email/email-types.ts
 * Purpose: Every kind of email the platform sends (CORE), in ONE place — like the settings registry: a module's types are
 *          DATA here (no module code is imported). "module" = the sellable module it belongs to: a queued email of a module
 *          the company no longer has is cancelled, not sent.
 *          ⚠ Labels are copied in the front end features/email-log/types.ts — change both.
 */
export const EMAIL_TYPES = {
    test: { label: "Test email", module: undefined },
    "owner-report": { label: "Monthly owner report", module: "leasing" },
    "rent-notice": { label: "Overdue rent notice", module: "leasing" },
    newsletter: { label: "Newsletter / memo", module: "communication" }, // Step 42
    "event-cancelled": { label: "Event cancelled", module: "communication" },
    "low-rating": { label: "Low rating alert", module: undefined }, // Step 43 (ratings are core)
    "inspection-form": { label: "Signed move-in / move-out form", module: "services" },
    notification: { label: "Notification", module: undefined }, // Step 44 (the resident app's notifications by email)
} as const;

export type EmailType = keyof typeof EMAIL_TYPES;
export const EMAIL_TYPE_KEYS = Object.keys(EMAIL_TYPES) as [EmailType, ...EmailType[]];

// Module of a stored type (unknown or core type → undefined)
export const emailModule = (type: string): string | undefined => (Object.hasOwn(EMAIL_TYPES, type) ? EMAIL_TYPES[type as EmailType].module : undefined);

// What an attachment keeps: a file that is already in StorageService
export type EmailAttachment = { storedName: string; fileName: string; contentType: string };
