/**
 * File: src/maintenance/dlp-periods/dlp-period.schema.ts
 * Purpose: Rules for the DLP period bodies and the list filter (Step 36):
 *          POST / PATCH /dlp-periods, POST /dlp-periods/:id/close, GET /dlp-periods?…
 *          The service checks the rest: building / levels / units of the company, an ACTIVE contractor,
 *          the building can't change once defects are linked.
 */
import { z } from "zod";

const isoDate = z.iso.date("Use the format YYYY-MM-DD");

// POST /dlp-periods, PATCH /dlp-periods/:id (same fields)
export const dlpPeriodSchema = z
    .object({
        buildingId: z.uuid("Select a building"),
        // Both empty = the whole building (incl. common areas); else only these levels (all their units) and units
        levelIds: z.array(z.uuid()).max(200).default([]),
        unitIds: z.array(z.uuid()).max(2000).default([]),
        vendorId: z.uuid("Select the contractor"),
        contractRef: z.string().trim().max(100).nullish(),
        handoverDate: isoDate,
        endDate: isoDate.nullish(), // empty = handover + the "defects" setting's months (default 12)
        retentionAmount: z.number().min(0).max(9_999_999_999).nullish(), // QAR, information only
        retentionNotes: z.string().trim().max(1000).nullish(),
        notes: z.string().trim().max(2000).nullish(),
    })
    .refine((v) => !v.endDate || v.endDate > v.handoverDate, { path: ["endDate"], message: "The end date must be after the handover date" });

// POST /dlp-periods/:id/close → final certificate / retention released
export const closePeriodSchema = z.object({ note: z.string().trim().max(1000).nullish() });

// GET /dlp-periods?buildingId=&vendorId=&status=ACTIVE&alert=ending|ended&search=
export const dlpPeriodFilterSchema = z.object({
    buildingId: z.uuid().optional(),
    vendorId: z.uuid().optional(),
    status: z.enum(["ACTIVE", "CLOSED"]).optional(),
    alert: z.enum(["ending", "ended"]).optional(), // dashboard links (dlp-rules.ts)
    search: z.string().trim().max(100).optional(), // code, contract reference, building or contractor name
});

// TypeScript types made from the schemas
export type DlpPeriodDto = z.infer<typeof dlpPeriodSchema>;
export type ClosePeriodDto = z.infer<typeof closePeriodSchema>;
export type DlpPeriodFilterDto = z.infer<typeof dlpPeriodFilterSchema>;
