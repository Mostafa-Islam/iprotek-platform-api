/**
 * File: src/maintenance/reports/reports.schema.ts
 * Purpose: Report keys and the query filters of the report routes (GET /reports/:key, /reports/:key/export).
 *          Dates are plain dates in the company time zone (YYYY-MM-DD), both required, at most 366 days apart.
 *          "status" is checked per report by ReportsService (each report has its own status list → 400).
 */
import { z } from "zod";

// The 7 reports (same keys as the front end features/reports/catalog.ts); "defects" = Contractor Defects (DLP, Step 36)
export const REPORT_KEYS = ["work-orders", "technicians", "ppm", "assets", "parts", "work-requests", "defects"] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];
export const reportKeySchema = z.enum(REPORT_KEYS, "Unknown report");

// Longest date range of one report (bigger ranges → 400)
export const MAX_RANGE_DAYS = 366;

const plainDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD");
const days = (from: string, to: string) => (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000;

export const reportFilterSchema = z
    .object({
        from: plainDate,
        to: plainDate,
        buildingId: z.uuid().optional(),
        categoryId: z.uuid().optional(),
        status: z.string().regex(/^[A-Z_]{2,30}$/, "Unknown status").optional(),
        staffId: z.uuid().optional(), // technician
        vendorId: z.uuid().optional(), // contractor (defects report)
        period: z.enum(["week", "month"]).default("month"), // PPM compliance buckets
    })
    .refine((f) => f.from <= f.to, { message: "The end date must be on or after the start date", path: ["to"] })
    .refine((f) => days(f.from, f.to) < MAX_RANGE_DAYS, { message: `Choose at most ${MAX_RANGE_DAYS} days`, path: ["from"] });

export type ReportFilterDto = z.infer<typeof reportFilterSchema>;
