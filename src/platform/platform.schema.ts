/**
 * File: src/platform/platform.schema.ts
 * Purpose: Bodies and filters of the Super Admin portal routes (/platform/…).
 *          Company: profile + Qatar National Address + phone (Qatar rules, src/common/qatar.ts);
 *          create adds the time zone (saved as the company's General setting), the first admin and the modules.
 *          Optional text fields accept null / "" = empty.
 */
import { z } from "zod";
import { checkPhone } from "../common/qatar.js";
import { FULL_REASON_MIN } from "../auth/platform-permissions.js";

// Optional text: "" → null
const optionalText = (max: number) =>
    z
        .string()
        .trim()
        .max(max)
        .nullish()
        .transform((v) => (v ? v : null));

// Same IANA check as the General settings
function isTimeZone(tz: string) {
    try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

// Profile fields (create and edit)
const profile = z.object({
    name: z.string().trim().min(2).max(100),
    nameAr: optionalText(100),
    crNumber: z
        .string()
        .trim()
        .regex(/^\d{1,10}(\/\d{1,3})?$/, "CR number: digits, optionally with a branch (e.g. 123456/1)")
        .nullish()
        .or(z.literal("").transform(() => null)),
    contactName: optionalText(100),
    contactEmail: z.email("Enter a valid email address").nullish().or(z.literal("").transform(() => null)),
    phone: optionalText(30), // "+974 44123456"
    // Qatar National Address (same limits as buildings)
    city: optionalText(60),
    zone: optionalText(10),
    street: optionalText(60),
    buildingNo: optionalText(10),
});

// PATCH /platform/companies/:id
export const updateCompanySchema = profile.superRefine((d, ctx) => checkPhone(d.phone, ctx));

// One module in the create form / PUT …/modules/:module ("YYYY-MM-DD" dates; expiry = last day included)
// PUT /platform/companies/:id/assistant-key (Step 44)
export const assistantKeySchema = z.object({ allowed: z.boolean() });

export const moduleSchema = z
    .object({
        enabled: z.boolean(),
        startsAt: z.iso.date("Use the format YYYY-MM-DD").nullish(),
        expiresAt: z.iso.date("Use the format YYYY-MM-DD").nullish(),
        notes: optionalText(300),
    })
    .superRefine((d, ctx) => {
        // "YYYY-MM-DD" strings compare correctly
        if (d.startsAt && d.expiresAt && d.expiresAt < d.startsAt) {
            ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "The expiry date must be on or after the start date" });
        }
    });

// POST /platform/companies
export const createCompanySchema = profile
    .extend({
        timeZone: z.string().refine(isTimeZone, "Unknown time zone").default("Asia/Qatar"),
        admin: z.object({
            name: z.string().trim().min(2).max(100),
            email: z.email("Enter a valid email address"),
        }),
        modules: z.array(z.string().trim().max(30)).max(10), // sellable module keys turned on from today
    })
    .superRefine((d, ctx) => checkPhone(d.phone, ctx));

// PATCH /platform/companies/:id/status (a reason is required to suspend)
export const companyStatusSchema = z
    .object({
        status: z.enum(["ACTIVE", "INACTIVE"]),
        reason: optionalText(300),
    })
    .superRefine((d, ctx) => {
        if (d.status === "INACTIVE" && (d.reason ?? "").length < 5) {
            ctx.addIssue({ code: "custom", path: ["reason"], message: "Say why the company is suspended (at least 5 characters)" });
        }
    });

// POST /platform/companies/:id/support-sessions — the reason is checked in the service (required for FULL)
export const enterCompanySchema = z.object({ reason: optionalText(300) });
export const FULL_REASON_MESSAGE = `Give a reason of at least ${FULL_REASON_MIN} characters (full access changes the company's data)`;

// POST /platform/companies/:id/test-email
export const testEmailSchema = z.object({ to: z.email("Enter a valid email address") });

// GET /platform/companies?search=&status=&module=
export const companyFilterSchema = z.object({
    search: z.string().trim().max(100).optional(),
    status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
    module: z.string().trim().max(30).optional(),
});

export type CreateCompanyDto = z.infer<typeof createCompanySchema>;
export type UpdateCompanyDto = z.infer<typeof updateCompanySchema>;
export type ModuleDto = z.infer<typeof moduleSchema>;
export type CompanyStatusDto = z.infer<typeof companyStatusSchema>;
export type EnterCompanyDto = z.infer<typeof enterCompanySchema>;
export type TestEmailDto = z.infer<typeof testEmailSchema>;
export type CompanyFilterDto = z.infer<typeof companyFilterSchema>;
