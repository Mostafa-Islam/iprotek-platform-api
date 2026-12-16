/**
 * File: src/communication/announcements/announcement.schema.ts
 * Purpose: Body of POST / PATCH /announcements (the whole form each time). endsOn null = no end: shown until it is archived.
 */
import { z } from "zod";
import { audienceSchema, bodyField, titleField } from "../audience/audience.schema.js";

const plainDate = z.iso.date("Choose a date");

export const announcementSchema = z
    .object({
        title: titleField,
        body: bodyField,
        priority: z.enum(["NORMAL", "IMPORTANT"]).default("NORMAL"),
        pinned: z.boolean().default(false),
        startsOn: plainDate,
        endsOn: plainDate.nullish().transform((v) => v ?? null),
        audience: audienceSchema,
    })
    .refine((a) => a.endsOn === null || a.endsOn >= a.startsOn, { message: "The end date must be on or after the start date", path: ["endsOn"] });

export type AnnouncementDto = z.infer<typeof announcementSchema>;
