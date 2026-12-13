/**
 * File: src/facilities/reports/facility-reports.schema.ts
 * Purpose: Query filters of the Facility Usage report (GET /facility-reports/usage, …/export): plain dates in the company
 *          time zone (bookings STARTING in the period), both required, at most 366 days apart (same rule as the
 *          Maintenance reports); building, facility and status are optional.
 */
import { z } from "zod";
import { BOOKING_STATUSES } from "../bookings/booking.schema.js";

export const MAX_RANGE_DAYS = 366;

const plainDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD");
const days = (from: string, to: string) => (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000;

export const usageFilterSchema = z
    .object({
        from: plainDate,
        to: plainDate,
        buildingId: z.uuid().optional(),
        facilityId: z.uuid().optional(),
        status: z.enum(BOOKING_STATUSES, "Unknown status").optional(),
    })
    .refine((f) => f.from <= f.to, { message: "The end date must be on or after the start date", path: ["to"] })
    .refine((f) => days(f.from, f.to) < MAX_RANGE_DAYS, { message: `Choose at most ${MAX_RANGE_DAYS} days`, path: ["from"] });

export type UsageFilterDto = z.infer<typeof usageFilterSchema>;
