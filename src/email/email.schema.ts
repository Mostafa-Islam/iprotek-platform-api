/**
 * File: src/email/email.schema.ts
 * Purpose: Query filters of GET /email-log. Dates are plain dates in the company time zone.
 */
import { z } from "zod";
import { EMAIL_STATUSES } from "./email-rules.js";
import { EMAIL_TYPE_KEYS } from "./email-types.js";

const plainDate = z.iso.date("Use the date format YYYY-MM-DD");

export const emailFilterSchema = z
    .object({
        status: z.enum(EMAIL_STATUSES).optional(),
        type: z.enum(EMAIL_TYPE_KEYS).optional(),
        from: plainDate.optional(),
        to: plainDate.optional(),
        q: z.string().trim().max(100).optional(), // words of the subject, or the address
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
    })
    .refine((f) => !f.from || !f.to || f.from <= f.to, { message: "The end date must be on or after the start date", path: ["to"] });

export type EmailFilterDto = z.infer<typeof emailFilterSchema>;
