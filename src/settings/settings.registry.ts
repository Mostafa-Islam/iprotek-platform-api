/**
 * File: src/settings/settings.registry.ts
 * Purpose: Every company setting key, with its zod rules and DEFAULT values — the one place to add a key.
 *          A company has no row until it saves → GET returns the defaults.
 *          Keys:
 *          - "general"     → display name, time zone, currency, date format, week start
 *          - "work-orders" → which work-order fields are required / optional / disabled + toggles
 *                            (read by the Maintenance module's work orders in Step 21).
 *          - "defects"     → DLP tracking (Step 36): target fix days per severity, default DLP length,
 *                            joint inspection required before "rectified".
 *          - "leasing"     → Leasing & Contracts (Step 38): offer approval mode, four-eyes, default term / notice /
 *                            deposit / cheques, registration required to activate, offer validity.
 *          - "rent"        → Rent, cheques and deposits (Step 39, module "leasing"): grace days, bounced cheque fee, refund four-eyes,
 *                            facility block for overdue rent (Step 40).
 *          - "email"       → sender name and reply-to of the company's emails (Step 41)
 *          - "leasing-emails" → automatic emails of the module "leasing" (Step 41): monthly owner report (on / off, day), overdue
 *                            rent notices (on / off, reminder days)
 *          - "ratings"     → low-rating alert by email and its addresses (Step 43, core)
 *          - "services"    → block new service requests for units with overdue rent (Step 43, module "services")
 *          - "inspections" → move-in / move-out forms: checklist template, keys, email the signed form (Step 43, module "services")
 *          - "notifications" → extra emails and the event reminder of the resident app (Step 44, core)
 *          - "assistant"   → AI chat: on / off, provider, model, daily limit, tone, amounts allowed (Step 44, module "assistant")
 *          - "whatsapp"    → provider, phone number id, notifications and template names (Step 44, module "whatsapp")
 *          Keys of external services are NOT settings: src/secrets/ keeps them encrypted.
 *          Module keys are DATA here (no module code is imported) — CLAUDE.md §3.1.
 */
import { z } from "zod";

// ---------- "general" ----------

export const CURRENCIES = ["QAR", "SAR", "AED", "KWD", "BHD", "OMR", "USD", "EUR"] as const;
export const DATE_FORMATS = ["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD", "DD MMM YYYY"] as const;
export const WEEK_STARTS = ["Sunday", "Monday", "Saturday"] as const;

// A real IANA time zone ("Asia/Qatar"): Intl throws on unknown names
function isTimeZone(tz: string) {
    try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

const generalSchema = z.object({
    companyDisplayName: z.string().trim().max(100), // "" = use the company name
    timezone: z.string().refine(isTimeZone, "Unknown time zone"),
    currency: z.enum(CURRENCIES),
    dateFormat: z.enum(DATE_FORMATS),
    weekStart: z.enum(WEEK_STARTS),
});

const GENERAL_DEFAULTS: z.infer<typeof generalSchema> = {
    companyDisplayName: "",
    timezone: "Asia/Qatar",
    currency: "QAR",
    dateFormat: "DD/MM/YYYY",
    weekStart: "Sunday",
};

// ---------- "work-orders" ----------

// How a field shows on the work-order form
const requirement = z.enum(["required", "optional", "disabled"]);

const workOrdersSchema = z.object({
    fields: z.object({
        // A work order always needs a description → it can't be disabled
        description: z.enum(["required", "optional"], { error: "The description can't be disabled" }),
        image: requirement,
        category: requirement,
        priority: requirement,
        asset: requirement,
        dueDate: requirement,
        tasks: requirement,
        vendor: requirement,
        requester: requirement,
        files: requirement,
    }),
    autoAssignCreator: z.boolean(), // the creator becomes an assignee
    autoAssignRequestApprover: z.boolean(), // whoever approves a work request is assigned
    autoStartTimer: z.boolean(), // labor timer starts when work starts
    notifyRequesterOnUpdates: z.boolean(),
    notifyOnClosedUpdates: z.boolean(), // keep notifying after the work order is closed
    notifyDueBefore: z.object({ enabled: z.boolean(), days: z.int().min(1).max(30) }),
    includeLaborCosts: z.boolean(), // labor time × rate added to the work-order cost
    notifyRequesterOnComplete: z.boolean(),
    requireSignatureOnClose: z.boolean(),
    requireAfterPhotoOnComplete: z.boolean(), // COMPLETED needs at least one AFTER photo (Step 29)
});

// Like TimeTec: every field optional except the description
const WORK_ORDER_DEFAULTS: z.infer<typeof workOrdersSchema> = {
    fields: {
        description: "required",
        image: "optional",
        category: "optional",
        priority: "optional",
        asset: "optional",
        dueDate: "optional",
        tasks: "optional",
        vendor: "optional",
        requester: "optional",
        files: "optional",
    },
    autoAssignCreator: false,
    autoAssignRequestApprover: false,
    autoStartTimer: false,
    notifyRequesterOnUpdates: true,
    notifyOnClosedUpdates: false,
    notifyDueBefore: { enabled: false, days: 1 },
    includeLaborCosts: false,
    notifyRequesterOnComplete: true,
    requireSignatureOnClose: false,
    requireAfterPhotoOnComplete: false, // saved values without it get this default (deep merge)
};

// ---------- "defects" (Step 36, DLP tracking) ----------

// Days the contractor gets to fix a defect, counted from the day it is sent (the office can change the date)
const days = z.int("Whole days").min(1, "At least 1 day").max(365, "At most 365 days");

const defectsSchema = z.object({
    targetDays: z.object({ LOW: days, MEDIUM: days, HIGH: days, CRITICAL: days }),
    defaultDlpMonths: z.int("Whole months").min(1, "At least 1 month").max(120, "At most 120 months"), // end date = handover + N months
    requireInspectionBeforeRectified: z.boolean(), // "rectified" only after at least one joint inspection
});

// Qatar FM practice (to confirm with the customer): critical next day, 12-month DLP, inspection optional
const DEFECT_DEFAULTS: z.infer<typeof defectsSchema> = {
    targetDays: { LOW: 30, MEDIUM: 14, HIGH: 7, CRITICAL: 1 },
    defaultDlpMonths: 12,
    requireInspectionBeforeRectified: false,
};

// ---------- "leasing" (Step 38, Leasing & Contracts) ----------

// Which offers need an approver (leasing.approve): every offer, only those below the unit's asking rent (or with free
// months), or none (the offer goes straight to APPROVED when submitted)
export const OFFER_APPROVAL_MODES = ["ALWAYS", "BELOW_ASKING", "NEVER"] as const;

// The same values as the CommissionBasis / CommissionPayer enums of the database
export const COMMISSION_BASES = ["PERCENT_OF_ANNUAL_RENT", "MONTHS_OF_RENT"] as const;
export const COMMISSION_PAYERS = ["OWNER", "TENANT", "COMPANY"] as const;

const leasingSchema = z.object({
    offerApproval: z.enum(OFFER_APPROVAL_MODES),
    fourEyes: z.boolean(), // the person who submitted an offer can't approve it
    defaultTermMonths: z.int("Whole months").min(1, "At least 1 month").max(120, "At most 120 months"),
    defaultNoticeMonths: z.int("Whole months").min(0, "0 or more").max(12, "At most 12 months"),
    defaultDepositMonths: z.number().min(0, "0 or more").max(12, "At most 12 months"), // deposit = N × monthly rent (recorded only)
    defaultChequeCount: z.int("Whole number").min(1, "At least 1").max(60, "At most 60"),
    requireRegistrationToActivate: z.boolean(), // activation needs the lease registration number + date
    // Agents' commission (Step 40, #13): the defaults of a contract that names an agent
    commissionBasis: z.enum(COMMISSION_BASES),
    commissionValue: z.number("Enter a value").min(0, "0 or more").max(100, "At most 100").multipleOf(0.01, "At most 2 decimals"), // % of the annual rent, or months
    commissionPayer: z.enum(COMMISSION_PAYERS),
    commissionOnRenewal: z.boolean(), // a renewal makes a commission too
    commissionFourEyes: z.boolean(), // who activated the lease can't approve its commission
    offerValidDays: z.int("Whole days").min(1, "At least 1 day").max(90, "At most 90 days"), // default "valid until" = today + N
});

// Qatar practice (to confirm with the customer): 1-year leases, 12 post-dated cheques, 1 month deposit, 2 months notice;
// registration usually happens after signing → a warning, not a block
const LEASING_DEFAULTS: z.infer<typeof leasingSchema> = {
    offerApproval: "ALWAYS",
    fourEyes: true,
    defaultTermMonths: 12,
    defaultNoticeMonths: 2,
    defaultDepositMonths: 1,
    defaultChequeCount: 12,
    requireRegistrationToActivate: false,
    commissionBasis: "MONTHS_OF_RENT",
    commissionValue: 0.5, // half a month
    commissionPayer: "TENANT",
    commissionOnRenewal: false,
    commissionFourEyes: true,
    offerValidDays: 7,
};

// ---------- "rent" (Step 39, module "leasing") ----------

const rentSchema = z.object({
    graceDays: z.int("Whole days").min(0, "0 or more").max(30, "At most 30 days"), // late only after due date + N days
    bouncedChequeFee: z.number("Enter an amount").min(0, "0 or more").max(100_000, "Too large").multipleOf(0.01, "At most 2 decimals"), // default bank charge, recorded only
    refundFourEyes: z.boolean(), // who asks for a deposit refund can't approve it
    // Defaulters (Step 40, #11): a unit whose rent is overdue can't book facilities (leasing/rent/arrears-restriction.ts)
    restrictOnArrears: z.boolean(),
    restrictAfterDays: z.int("Whole days").min(0, "0 or more").max(365, "At most 365 days"), // more than N days after the due date
    restrictMinAmount: z.number("Enter an amount").min(0, "0 or more").max(1_000_000, "Too large").multipleOf(0.01, "At most 2 decimals"), // QAR
});

const RENT_DEFAULTS: z.infer<typeof rentSchema> = {
    graceDays: 5,
    bouncedChequeFee: 0,
    refundFourEyes: true,
    restrictOnArrears: true,
    restrictAfterDays: 30,
    restrictMinAmount: 1,
};

// ---------- "email" (Step 41, core) ----------

const emailSchema = z.object({
    senderName: z.string().trim().max(80, "Maximum 80 characters").regex(/^[^<>"\r\n]*$/, "Without < > or quotes"), // "" = the company's display name
    replyTo: z.union([z.literal(""), z.email("Enter a valid email address")]), // "" = answers go to the platform's address
});

const EMAIL_DEFAULTS: z.infer<typeof emailSchema> = { senderName: "", replyTo: "" };

// ---------- "leasing-emails" (Step 41, module "leasing") ----------

const reminderDays = z.int("Whole days").min(1, "At least 1 day").max(60, "At most 60 days");

const leasingEmailsSchema = z
    .object({
        ownerReport: z.boolean(), // send the monthly owner report by itself
        ownerReportDay: z.int("Whole number").min(1, "From 1").max(28, "Up to 28"), // day of the month, for the month before
        rentNotices: z.boolean(), // overdue notice + reminders to the Master Tenant
        reminder1Days: reminderDays, // days after the rent became overdue (= after the grace days)
        reminder2Days: reminderDays,
    })
    .refine((s) => s.reminder2Days > s.reminder1Days, { message: "The second reminder comes after the first one", path: ["reminder2Days"] });

// Off until the company switches them on: nobody gets a surprise email
const LEASING_EMAILS_DEFAULTS: z.infer<typeof leasingEmailsSchema> = { ownerReport: false, ownerReportDay: 5, rentNotices: false, reminder1Days: 7, reminder2Days: 14 };

// ---------- "communication-emails" (Step 42, module "communication") ----------

const communicationEmailsSchema = z.object({
    newsletters: z.boolean(), // newsletters / memos also go out by email (the Messages inbox always gets them)
    eventCancellations: z.boolean(), // tell residents who answered "going" by email when an event is cancelled
});

// Off until the company switches them on: nobody gets a surprise email
const COMMUNICATION_EMAILS_DEFAULTS: z.infer<typeof communicationEmailsSchema> = { newsletters: false, eventCancellations: false };

// ---------- "ratings" (Step 43, core) ----------

const officeEmail = z.union([z.literal(""), z.email("Enter a valid email address")]);

const ratingsSchema = z
    .object({
        lowRatingEmail: z.boolean(), // 1–2 stars → an email to the building's office
        defaultEmail: officeEmail, // buildings without their own address; "" = no email for them
        buildingEmails: z.array(z.object({ buildingId: z.uuid(), email: z.email("Enter a valid email address") })).max(500),
    })
    .refine((s) => new Set(s.buildingEmails.map((b) => b.buildingId)).size === s.buildingEmails.length, { message: "One address per building", path: ["buildingEmails"] });

const RATINGS_DEFAULTS: z.infer<typeof ratingsSchema> = { lowRatingEmail: false, defaultEmail: "", buildingEmails: [] };

// ---------- "services" and "inspections" (Step 43, module "services") ----------

const servicesSchema = z.object({
    // Reads the core UnitRestriction rows with source ARREARS: they exist while the "rent" setting restrictOnArrears is on
    blockOnArrears: z.boolean(),
});

const SERVICES_DEFAULTS: z.infer<typeof servicesSchema> = { blockOnArrears: false };

const label = (max: number) => z.string().trim().min(1, "Type a name").max(max, `Maximum ${max} characters`);
const noRepeat = (names: string[]) => new Set(names.map((n) => n.toLowerCase())).size === names.length;

const inspectionsSchema = z.object({
    emailSignedForm: z.boolean(), // the PDF to the resident (their portal login is locked after the move-out)
    // The checklist of new forms; a form keeps its own copy
    rooms: z
        .array(z.object({ name: label(60), items: z.array(label(100)).min(1, "Add at least one item").max(30).refine(noRepeat, "An item is there twice") }))
        .min(1, "Add at least one room")
        .max(30)
        .refine((rooms) => noRepeat(rooms.map((r) => r.name)), "A room is there twice"),
    keys: z.array(label(60)).max(20).refine(noRepeat, "A key is there twice"), // keys / access cards counted on the form
});

const INSPECTIONS_DEFAULTS: z.infer<typeof inspectionsSchema> = {
    emailSignedForm: false,
    rooms: [
        { name: "Entrance and living room", items: ["Walls and paint", "Floor", "Doors and locks", "Windows and curtains", "Lights and sockets"] },
        { name: "Kitchen", items: ["Walls and paint", "Cabinets and countertop", "Sink and taps", "Appliances"] },
        { name: "Bedrooms", items: ["Walls and paint", "Floor", "Wardrobes", "Windows and curtains", "Lights and sockets"] },
        { name: "Bathrooms", items: ["Tiles", "Shower and taps", "Toilet", "Water heater"] },
        { name: "Air conditioning", items: ["Indoor units", "Remote controls"] },
    ],
    keys: ["Main door key", "Room keys", "Access card", "Parking remote"],
};

// ---------- "notifications" (Step 44, core) ----------

const notificationsSchema = z.object({
    emails: z.boolean(), // also send a notification by email to residents who chose email (and when WhatsApp can't deliver)
    eventReminderHours: z.int("Whole number").min(1, "At least 1 hour").max(72, "At most 72 hours"),
});

// Emails off until the company switches them on: nobody gets a surprise email
const NOTIFICATIONS_DEFAULTS: z.infer<typeof notificationsSchema> = { emails: false, eventReminderHours: 24 };

// ---------- "assistant" (Step 44, module "assistant") ----------

// Models the office may choose (ids of the Claude API)
export const ASSISTANT_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"] as const;

const assistantSchema = z.object({
    enabled: z.boolean(),
    provider: z.enum(["anthropic", "fake"]), // fake = canned answers (development and tests)
    model: z.enum(ASSISTANT_MODELS),
    dailyLimit: z.int("Whole number").min(1, "At least 1").max(200, "At most 200"), // messages per resident and day
    tone: z.string().trim().max(2000, "Maximum 2000 characters"), // "tone and extra rules", added to the fixed rules
    showAmounts: z.boolean(), // may it tell a resident their own rent?
});

const ASSISTANT_DEFAULTS: z.infer<typeof assistantSchema> = { enabled: false, provider: "anthropic", model: "claude-haiku-5-5", dailyLimit: 30, tone: "", showAmounts: false };

// ---------- "whatsapp" (Step 44, module "whatsapp") ----------

const templateName = z.string().trim().max(512).regex(/^[a-z0-9_]*$/, "Small letters, numbers and _ only");

const whatsappSchema = z.object({
    enabled: z.boolean(),
    provider: z.enum(["meta", "fake"]), // fake = /dev/whatsapp (development and tests)
    phoneNumberId: z.string().trim().max(50).regex(/^\d*$/, "Digits only"),
    displayNumber: z.string().trim().max(30), // shown to residents, "+974 44123456"
    notifications: z.boolean(), // tell the requester about status changes on WhatsApp
    // Approved template names of the WhatsApp Business account; "" = no message of this kind outside the 24-hour window
    templates: z.object({ approved: templateName, converted: templateName, done: templateName, rejected: templateName }),
    templateLanguage: z.string().trim().min(2).max(10),
});

const WHATSAPP_DEFAULTS: z.infer<typeof whatsappSchema> = {
    enabled: false,
    provider: "meta",
    phoneNumberId: "",
    displayNumber: "",
    notifications: false,
    templates: { approved: "", converted: "", done: "", rejected: "" },
    templateLanguage: "en",
};

// ---------- Registry ----------

// "module" = the sellable module a key belongs to (data, no module code): GET / PUT answer 403 without it
export const SETTINGS = {
    general: { schema: generalSchema, defaults: GENERAL_DEFAULTS, module: undefined },
    "work-orders": { schema: workOrdersSchema, defaults: WORK_ORDER_DEFAULTS, module: "maintenance" },
    defects: { schema: defectsSchema, defaults: DEFECT_DEFAULTS, module: "maintenance" },
    leasing: { schema: leasingSchema, defaults: LEASING_DEFAULTS, module: "leasing" },
    rent: { schema: rentSchema, defaults: RENT_DEFAULTS, module: "leasing" },
    email: { schema: emailSchema, defaults: EMAIL_DEFAULTS, module: undefined },
    "leasing-emails": { schema: leasingEmailsSchema, defaults: LEASING_EMAILS_DEFAULTS, module: "leasing" },
    "communication-emails": { schema: communicationEmailsSchema, defaults: COMMUNICATION_EMAILS_DEFAULTS, module: "communication" },
    ratings: { schema: ratingsSchema, defaults: RATINGS_DEFAULTS, module: undefined },
    services: { schema: servicesSchema, defaults: SERVICES_DEFAULTS, module: "services" },
    inspections: { schema: inspectionsSchema, defaults: INSPECTIONS_DEFAULTS, module: "services" },
    notifications: { schema: notificationsSchema, defaults: NOTIFICATIONS_DEFAULTS, module: undefined },
    assistant: { schema: assistantSchema, defaults: ASSISTANT_DEFAULTS, module: "assistant" },
    whatsapp: { schema: whatsappSchema, defaults: WHATSAPP_DEFAULTS, module: "whatsapp" },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]["schema"]>;

// "general" → true, "foo" → false
export const isSettingKey = (key: string): key is SettingKey => Object.hasOwn(SETTINGS, key);

// Module of a key ("work-orders" → "maintenance"); core keys and unknown keys → undefined
export const settingModule = (key: string): string | undefined => (isSettingKey(key) ? SETTINGS[key].module : undefined);
