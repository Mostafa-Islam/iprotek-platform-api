/**
 * File: src/ratings/rating.schema.ts
 * Purpose: Rules for the rating routes (CORE, Step 43): a resident's rating, the office's filters, handling a low rating, the
 *          report filters (plain dates in the company time zone, at most 366 days — like the other reports).
 */
import { z } from "zod";

export const RATING_SOURCES = ["WORK_ORDER", "SERVICE_REQUEST"] as const;

export const rateSchema = z.object({
    source: z.enum(RATING_SOURCES),
    id: z.uuid(), // the work order / service request
    stars: z.int("Choose 1 to 5 stars").min(1, "Choose 1 to 5 stars").max(5, "Choose 1 to 5 stars"),
    comment: z.string().trim().max(1000).nullish(),
});

// Low rating handled without a new work request
export const handleSchema = z.object({ note: z.string().trim().min(3, "Say what was done").max(1000) });

// … or with one
export const followUpSchema = z.object({
    title: z.string().trim().min(3, "Title is required").max(150),
    description: z.string().trim().min(3, "Describe the problem").max(4000),
});

export const ratingFilterSchema = z.object({
    view: z.enum(["low", "low-open"]).optional(), // low-open = waiting for the office
    source: z.enum(RATING_SOURCES).optional(),
    buildingId: z.uuid().optional(),
    staffId: z.uuid().optional(),
    vendorId: z.uuid().optional(),
    search: z.string().trim().max(100).optional(),
});

export const ratingSummarySchema = z.object({ by: z.enum(["staff", "vendor"]) });

const MAX_RANGE_DAYS = 366;
const plainDate = z.iso.date("Use the date format YYYY-MM-DD");
const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

export const ratingReportSchema = z
    .object({
        from: plainDate,
        to: plainDate,
        buildingId: z.uuid().optional(),
        source: z.enum(RATING_SOURCES).optional(),
        staffId: z.uuid().optional(),
        vendorId: z.uuid().optional(),
    })
    .refine((f) => f.from <= f.to, { message: "The end date must be on or after the start date", path: ["to"] })
    .refine((f) => days(f.from, f.to) < MAX_RANGE_DAYS, { message: `Choose at most ${MAX_RANGE_DAYS} days`, path: ["from"] });

export type RateDto = z.infer<typeof rateSchema>;
export type HandleDto = z.infer<typeof handleSchema>;
export type FollowUpDto = z.infer<typeof followUpSchema>;
export type RatingFilterDto = z.infer<typeof ratingFilterSchema>;
export type RatingSummaryDto = z.infer<typeof ratingSummarySchema>;
export type RatingReportDto = z.infer<typeof ratingReportSchema>;
