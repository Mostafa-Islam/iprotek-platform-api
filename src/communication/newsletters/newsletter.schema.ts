/**
 * File: src/communication/newsletters/newsletter.schema.ts
 * Purpose: Bodies of the newsletter routes and the attachment limits (3 files of 5 MB, PDF or image,
 *          10 MB together: every email carries all of them, and mail servers refuse big emails).
 */
import { z } from "zod";
import { MB } from "../../common/storage/uploads.js";
import { audienceSchema, bodyField, localDateTime, titleField } from "../audience/audience.schema.js";

export const MAX_NEWSLETTER_FILES = 3;
export const MAX_NEWSLETTER_FILE_BYTES = 5 * MB;
export const MAX_NEWSLETTER_TOTAL_BYTES = 10 * MB;

// Sizes of the files it has + the new ones; null = they fit
export function totalSizeProblem(existing: number[], added: number[]): string | null {
    const sum = (sizes: number[]) => sizes.reduce((total, size) => total + size, 0);
    if (sum(existing) + sum(added) <= MAX_NEWSLETTER_TOTAL_BYTES) return null;
    return `All attachments together can't be larger than ${MAX_NEWSLETTER_TOTAL_BYTES / MB} MB${existing.length ? ` (it has ${(sum(existing) / MB).toFixed(1)} MB)` : ""}`;
}

export const newsletterSchema = z.object({
    kind: z.enum(["NEWSLETTER", "MEMO"]).default("NEWSLETTER"),
    title: titleField, // also the email's subject
    body: bodyField,
    audience: audienceSchema,
});
export type NewsletterDto = z.infer<typeof newsletterSchema>;

export const scheduleSchema = z.object({ at: localDateTime });
export type ScheduleDto = z.infer<typeof scheduleSchema>;
