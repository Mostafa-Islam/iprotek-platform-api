/**
 * File: src/communication/audience/audience.schema.ts
 * Purpose: The audience as the forms send it (announcements, newsletters, events): the whole company OR chosen places, and the
 *          resident groups (none = everybody). Also the fields the three forms share.
 */
import { z } from "zod";
import { RESIDENT_GROUP_KEYS } from "./audience-rules.js";

export const MAX_TARGETS = 1_000;

const optionalId = z.uuid().nullish().transform((v) => v ?? null);

export const audienceSchema = z
    .object({
        wholeCompany: z.boolean(),
        groups: z.array(z.enum(RESIDENT_GROUP_KEYS)).max(RESIDENT_GROUP_KEYS.length).default([]),
        targets: z
            .array(z.object({ buildingId: z.uuid(), levelId: optionalId, unitId: optionalId }))
            .max(MAX_TARGETS, `At most ${MAX_TARGETS} places`)
            .default([]),
    })
    .refine((a) => a.wholeCompany || a.targets.length > 0, { message: "Choose who it is for", path: ["targets"] })
    .refine((a) => !a.wholeCompany || a.targets.length === 0, { message: "Choose the whole company or places, not both", path: ["targets"] });

export type AudienceDto = z.infer<typeof audienceSchema>;

// Simple marks, never HTML (rich-text.ts)
export const titleField = z.string().trim().min(3, "At least 3 characters").max(150, "Maximum 150 characters").regex(/^[^\r\n]*$/, "One line only");
export const bodyField = z.string().trim().min(1, "Write a text").max(10_000, "Maximum 10,000 characters");

// "2026-12-20T18:00" = a datetime-local field, company time zone. A day that doesn't exist (31 Feb) is refused
export const localDateTime = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, "Choose a date and time")
    .refine((v) => z.iso.date().safeParse(v.slice(0, 10)).success, "Choose a real date");
