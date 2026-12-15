/**
 * File: src/leasing/owner-billing/reports/owner-reports.schema.ts
 * Purpose: Keys and filters of the owner billing reports (Step 40): owner-statement-summary and management-fee-income (issued
 *          invoices whose period ENDS in the dates), commissions (leases activated in the dates). At most 366 days, like every report.
 */
import { z } from "zod";
import { COMMISSION_STATUSES } from "../../commissions/commission-status.js";
import { plainDate } from "../../leasing.schema.js";

export const OWNER_REPORT_KEYS = ["owner-statement-summary", "management-fee-income", "commissions"] as const;
export type OwnerReportKey = (typeof OWNER_REPORT_KEYS)[number];
const MAX_RANGE_DAYS = 366;

const days = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

export const ownerReportFilterSchema = z
    .object({
        from: plainDate,
        to: plainDate,
        buildingId: z.uuid().optional(),
        status: z.enum(COMMISSION_STATUSES).optional(), // commissions
    })
    .refine((f) => f.from <= f.to, { message: "The end date must be on or after the start date", path: ["to"] })
    .refine((f) => days(f.from, f.to) < MAX_RANGE_DAYS, { message: `Choose at most ${MAX_RANGE_DAYS} days`, path: ["from"] });

export const ownerReportKeySchema = z.enum(OWNER_REPORT_KEYS, "Unknown report");

export type OwnerReportFilterDto = z.infer<typeof ownerReportFilterSchema>;
