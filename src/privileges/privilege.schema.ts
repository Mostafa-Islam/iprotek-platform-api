/**
 * File: src/privileges/privilege.schema.ts
 * Purpose: Bodies and filters of the Privileges module (Step 44): tiers, cards, partners, offers, redeeming, classes, reports.
 *          Business rules are in tier-rules / offer-rules / class-rules.
 */
import { z } from "zod";
import { checkPhone } from "../common/qatar.js";
import { STEP_MINUTES } from "../common/slots/slot-rules.js";

const orNull = <T>(v: T | null | undefined) => v ?? null;
const emptyToNull = (v: string | null | undefined) => v || null;
const name = z.string().trim().min(2, "At least 2 characters").max(100, "Maximum 100 characters");
const optionalText = (max: number) => z.string().trim().max(max, `Maximum ${max} characters`).nullish().transform(emptyToNull);
const date = z.iso.date("Use the format YYYY-MM-DD");
const optionalDate = date.nullish().transform(orNull);
const money = z.number().min(0, "0 or more").max(99_999_999, "Too large").nullish().transform(orNull);
const status = z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE");
const tierIds = z.array(z.uuid()).max(50).default([]);

// ---------- Tiers ----------

export const tierSchema = z.object({
    name,
    nameAr: optionalText(100),
    color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Choose a colour"),
    benefits: z.string().trim().min(1, "Describe the benefits").max(2000, "Maximum 2000 characters"),
    rank: z.int("Whole number").min(1, "At least 1").max(99, "At most 99"),
    validMonths: z.int("Whole number").min(1, "At least 1").max(60, "At most 60").default(12),
    automatic: z.boolean().default(false),
    autoTypes: z.array(z.enum(["owner", "member", "master_tenant", "tenant_member"])).default([]),
    autoBuildingIds: z.array(z.uuid()).max(500).default([]),
    autoMinRent: money,
    status,
});
export type TierDto = z.infer<typeof tierSchema>;

// ---------- Cards ----------

export const giveCardSchema = z.object({ residentId: z.uuid("Choose the resident"), tierId: z.uuid("Choose the tier"), validUntil: optionalDate });
export type GiveCardDto = z.infer<typeof giveCardSchema>;

export const cardReasonSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(300) });
export const renewSchema = z.object({ validUntil: date });

export const cardFilterSchema = z.object({
    tierId: z.uuid().optional(),
    buildingId: z.uuid().optional(),
    state: z.enum(["valid", "expired", "ended"]).optional(),
    search: z.string().trim().max(100).optional(),
});
export type CardFilterDto = z.infer<typeof cardFilterSchema>;

// ---------- Partners and offers ----------

export const PARTNER_CATEGORIES = ["DINING", "SHOPPING", "HEALTH", "FITNESS", "BEAUTY", "ENTERTAINMENT", "HOME_SERVICES", "OTHER"] as const;

const endsAfterStart = (x: { startsOn: string; endsOn: string | null }) => !x.endsOn || x.endsOn >= x.startsOn;
const END_MESSAGE = { message: "The last day can't be before the first day", path: ["endsOn"] };

export const partnerSchema = z
    .object({
        name,
        nameAr: optionalText(100),
        category: z.enum(PARTNER_CATEGORIES),
        contactName: optionalText(100),
        contactPhone: optionalText(30),
        contactEmail: z.union([z.literal(""), z.email("Enter a valid email address")]).nullish().transform(emptyToNull),
        address: optionalText(300),
        startsOn: date,
        endsOn: optionalDate,
        status,
    })
    .superRefine((p, ctx) => checkPhone(p.contactPhone, ctx, "contactPhone"))
    .refine(endsAfterStart, END_MESSAGE);
export type PartnerDto = z.infer<typeof partnerSchema>;

export const offerSchema = z
    .object({
        title: name,
        titleAr: optionalText(100),
        description: z.string().trim().min(1, "Describe the offer").max(2000, "Maximum 2000 characters"),
        discountText: z.string().trim().min(1, "e.g. 20% off").max(60, "Maximum 60 characters"),
        terms: optionalText(2000),
        startsOn: date,
        endsOn: optionalDate,
        maxPerResident: z.int("Whole number").min(1, "At least 1").max(1000, "At most 1000").nullish().transform(orNull),
        tierIds,
        status,
    })
    .refine(endsAfterStart, END_MESSAGE);
export type OfferDto = z.infer<typeof offerSchema>;

// ---------- Partner page (no login) ----------

export const redeemCheckSchema = z.object({ card: z.string().trim().min(1, "Scan or type the card").max(300) });
export const redeemSchema = redeemCheckSchema.extend({ offerId: z.uuid("Choose the offer"), requestKey: z.uuid() });
export type RedeemDto = z.infer<typeof redeemSchema>;

// ---------- Classes ----------

export const CLASS_KINDS = ["GYM", "YOGA", "KIDS", "SWIMMING", "OTHER"] as const;

const MAX_SERIES_DAYS = 370;

export const classSchema = z
    .object({
        kind: z.enum(CLASS_KINDS),
        title: name,
        titleAr: optionalText(100),
        description: optionalText(2000),
        instructor: optionalText(100),
        buildingId: z.uuid().nullish().transform(orNull),
        placeUnitId: z.uuid().nullish().transform(orNull),
        placeText: z.string().trim().max(200, "Maximum 200 characters").default(""),
        repeat: z.enum(["ONCE", "WEEKLY"]),
        weekdays: z.array(z.int().min(0).max(6)).max(7).default([]),
        startsOn: date,
        endsOn: optionalDate,
        startTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Use the time format HH:MM"),
        durationMinutes: z.int("Whole number").min(STEP_MINUTES, `At least ${STEP_MINUTES}`).max(480, "At most 8 hours"),
        capacity: z.int("Whole number").min(1, "At least 1").max(1000, "At most 1000"),
        price: money,
        cutoffHours: z.int("Whole number").min(0, "0 or more").max(168, "At most 168").default(0),
        tierIds,
        status,
    })
    .refine((c) => c.placeUnitId || c.placeText, { message: "Choose a common area or type a place", path: ["placeText"] })
    .refine((c) => c.repeat === "ONCE" || c.weekdays.length > 0, { message: "Choose at least one day", path: ["weekdays"] })
    .refine((c) => c.repeat === "ONCE" || !!c.endsOn, { message: "Choose the last day", path: ["endsOn"] })
    .refine((c) => c.repeat === "ONCE" || !c.endsOn || c.endsOn >= c.startsOn, END_MESSAGE)
    .refine((c) => c.repeat === "ONCE" || !c.endsOn || Date.parse(c.endsOn) - Date.parse(c.startsOn) <= MAX_SERIES_DAYS * 86_400_000, { message: "At most one year", path: ["endsOn"] })
    .transform((c) => (c.repeat === "ONCE" ? { ...c, weekdays: [], endsOn: c.startsOn } : { ...c, weekdays: [...new Set(c.weekdays)].sort((a, b) => a - b), endsOn: c.endsOn! }));
export type ClassDto = z.infer<typeof classSchema>;

export const classFilterSchema = z.object({ status: z.enum(["ACTIVE", "INACTIVE"]).optional(), kind: z.enum(CLASS_KINDS).optional(), search: z.string().trim().max(100).optional() });
export type ClassFilterDto = z.infer<typeof classFilterSchema>;

export const cancelSessionSchema = z.object({ reason: z.string().trim().min(5, "At least 5 characters").max(300) });
export const attendanceSchema = z.object({ attended: z.boolean().nullable() });
export const officeBookSchema = z.object({ residentId: z.uuid("Choose the resident") });

// ---------- Reports ----------

export const PRIVILEGE_REPORTS = ["card-holders", "offer-redemptions", "class-attendance"] as const;
export type PrivilegeReportKey = (typeof PRIVILEGE_REPORTS)[number];

export const privilegeReportSchema = z
    .object({ from: date, to: date, buildingId: z.uuid().optional(), partnerId: z.uuid().optional() })
    .refine((f) => f.to >= f.from, { message: "The end date is before the start date", path: ["to"] })
    .refine((f) => Date.parse(f.to) - Date.parse(f.from) <= 1826 * 86_400_000, { message: "At most 5 years", path: ["to"] });
export type PrivilegeReportDto = z.infer<typeof privilegeReportSchema>;
