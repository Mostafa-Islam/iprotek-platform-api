/**
 * File: src/leasing/reports/leasing-reports.schema.ts
 * Purpose: Keys and filters of the Leasing reports (Step 38c): occupancy (as of today — the dates are not used), lease-expiry
 *          (contracts whose (planned) end falls in the period + ended — not renewed), pipeline (enquiries created in the
 *          period). Period at most 366 days (like every report).
 */
import { z } from "zod";
import { ENQUIRY_SOURCES } from "../enquiries/enquiry.schema.js";

export const LEASING_REPORT_KEYS = ["occupancy", "lease-expiry", "pipeline"] as const;
export type LeasingReportKey = (typeof LEASING_REPORT_KEYS)[number];
export const MAX_RANGE_DAYS = 366;

const plainDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD");
const days = (from: string, to: string) => (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000;

export const leasingReportFilterSchema = z
    .object({
        from: plainDate,
        to: plainDate,
        buildingId: z.uuid().optional(),
        kind: z.enum(["TENANT_LEASE", "MANAGEMENT"]).optional(), // lease-expiry
        source: z.enum(ENQUIRY_SOURCES).optional(), // pipeline
        officerId: z.uuid().optional(), // pipeline: the enquiry's leasing officer
    })
    .refine((f) => f.from <= f.to, { message: "The end date must be on or after the start date", path: ["to"] })
    .refine((f) => days(f.from, f.to) < MAX_RANGE_DAYS, { message: `Choose at most ${MAX_RANGE_DAYS} days`, path: ["from"] });

export const reportKeySchema = z.enum(LEASING_REPORT_KEYS, "Unknown report");

export type LeasingReportFilterDto = z.infer<typeof leasingReportFilterSchema>;
