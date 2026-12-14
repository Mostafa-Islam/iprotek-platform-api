/**
 * File: src/leasing/rent/reports/rent-reports.schema.ts
 * Purpose: Keys and filters of the rent reports (Step 39): rent-collection (the period = due dates for billed, payment dates
 *          for collected), arrears-aging (as of today — the dates are not used), cheque-register (cheque dates in the period),
 *          deposits-held (as of today). Period at most 366 days (like every report).
 */
import { z } from "zod";
import { CHEQUE_STATUSES } from "../../cheques/cheque-status.js";
import { plainDate } from "../../leasing.schema.js";

export const RENT_REPORT_KEYS = ["rent-collection", "arrears-aging", "cheque-register", "deposits-held"] as const;
export type RentReportKey = (typeof RENT_REPORT_KEYS)[number];
const MAX_RANGE_DAYS = 366;

const days = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

export const rentReportFilterSchema = z
    .object({
        from: plainDate,
        to: plainDate,
        buildingId: z.uuid().optional(),
        status: z.enum(CHEQUE_STATUSES).optional(), // cheque-register
    })
    .refine((f) => f.from <= f.to, { message: "The end date must be on or after the start date", path: ["to"] })
    .refine((f) => days(f.from, f.to) < MAX_RANGE_DAYS, { message: `Choose at most ${MAX_RANGE_DAYS} days`, path: ["from"] });

export const rentReportKeySchema = z.enum(RENT_REPORT_KEYS, "Unknown report");

export type RentReportFilterDto = z.infer<typeof rentReportFilterSchema>;
