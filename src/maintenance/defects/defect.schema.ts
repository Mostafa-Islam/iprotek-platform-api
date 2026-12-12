/**
 * File: src/maintenance/defects/defect.schema.ts
 * Purpose: Rules for the defect bodies and the list filter (Step 36):
 *          POST / PATCH /defects, GET /defects/eligibility, POST /defects/:id/assess | send | inspections | rectify |
 *          close | reopen | cancel | convert | comments | photos, GET /defects?…, and
 *          POST /work-requests/:id/convert-to-defect (defectFromRequestSchema).
 *          The service checks the rest (place, category, reporter, eligibility, flow, dates against the company's today).
 */
import { z } from "zod";
import { workOrderSchema } from "../work-orders/work-order.schema.js";
import { OVERRIDE_REASON_MIN } from "./defect-rules.js";

// Same values as the enums in schema.prisma
export const DEFECT_SEVERITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export const DEFECT_SOURCES = ["STAFF", "RESIDENT", "INSPECTION"] as const;
export const DEFECT_STATUSES = ["REPORTED", "ELIGIBLE", "NOT_ELIGIBLE", "SENT", "INSPECTED", "RECTIFIED", "REOPENED", "CLOSED", "CONVERTED", "CANCELLED"] as const;
export const DEFECT_PHOTO_KINDS = ["REPORTED", "INSPECTION", "RECTIFIED"] as const;
export const INSPECTION_ACTIONS = ["RECTIFY", "NOT_LIABLE"] as const;
type Status = (typeof DEFECT_STATUSES)[number];

// Photo limits (also used by the upload interceptor); file checks: common/storage/uploads.ts
export const MAX_DEFECT_PHOTOS = 20;
export const MAX_DEFECT_PHOTO_BYTES = 5 * 1024 * 1024;

const isoDate = z.iso.date("Use the format YYYY-MM-DD");
const note = z.string().trim().max(2000).nullish();

// What and where (shared by a new defect and a converted request)
const defectFields = {
    title: z.string().trim().min(3).max(150),
    description: z.string().trim().min(10, "Describe the defect (at least 10 characters)").max(4000),
    categoryId: z.uuid().nullish(), // a DEFECT category
    severity: z.enum(DEFECT_SEVERITIES, { error: "Choose the severity" }),
    buildingId: z.uuid("Select a building"),
    levelId: z.uuid().nullish(),
    unitId: z.uuid().nullish(),
};

// POST /defects, PATCH /defects/:id
export const defectSchema = z
    .object({
        ...defectFields,
        source: z.enum(DEFECT_SOURCES, { error: "Who found it?" }),
        reporterStaffId: z.uuid().nullish(), // STAFF: empty = the logged-in user's staff record / name
        reporterResidentId: z.uuid().nullish(), // RESIDENT: required
        reporterName: z.string().trim().max(100).nullish(), // INSPECTION: e.g. "Handover snagging" (empty = my name)
        reportedOn: isoDate, // decides eligibility; not in the future (service)
    })
    .superRefine((v, ctx) => {
        if (v.source === "RESIDENT" && !v.reporterResidentId) ctx.addIssue({ code: "custom", path: ["reporterResidentId"], message: "Choose the resident who reported it" });
    });

// POST /work-requests/:id/convert-to-defect → reporter and date come from the request
export const defectFromRequestSchema = z.object(defectFields);

// GET /defects/eligibility?buildingId=&levelId=&unitId=&reportedOn= → the rule's answer for the form
export const eligibilityQuerySchema = z.object({
    buildingId: z.uuid("Select a building"),
    levelId: z.uuid().optional(),
    unitId: z.uuid().optional(),
    reportedOn: isoDate,
});

// POST /defects/:id/assess → the office's decision; a decision against the rule needs a reason
export const assessSchema = z.object({
    eligible: z.boolean(),
    dlpPeriodId: z.uuid().nullish(), // eligible: the period it is claimed under (empty = the only matching one)
    reason: z.string().trim().max(1000).nullish(), // required (≥ OVERRIDE_REASON_MIN) for an override — checked in the service
});

// POST /defects/:id/send → to the contractor
export const sendSchema = z.object({
    targetDate: isoDate.nullish(), // empty = today + the severity's days (setting "defects")
    note,
});

// POST /defects/:id/inspections → one joint inspection
export const inspectionSchema = z.object({
    inspectedOn: isoDate, // not in the future (service)
    attendees: z.array(z.string().trim().min(2).max(100)).min(1, "Add who attended").max(20),
    contractorRep: z.string().trim().max(100).nullish(),
    findings: z.string().trim().min(5, "Write the findings (at least 5 characters)").max(4000),
    agreedAction: z.enum(INSPECTION_ACTIONS, { error: "Choose the agreed action" }),
    targetDate: isoDate.nullish(), // RECTIFY: a new fix-by date agreed (not in the past)
});

// POST /defects/:id/rectify (the contractor says it is fixed) · /close (verified)
export const optionalNoteSchema = z.object({ note });

// POST /defects/:id/reopen → back to the contractor with a new date
export const reopenSchema = z.object({
    reason: z.string().trim().min(5, "Say what is still wrong (at least 5 characters)").max(1000),
    targetDate: isoDate,
});

// POST /defects/:id/cancel
export const cancelSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(1000) });

// POST /defects/:id/convert → a normal work order body (+ why, for a back-charge)
export const convertDefectSchema = workOrderSchema.extend({
    backChargeReason: z.string().trim().max(1000).nullish(), // required (≥ OVERRIDE_REASON_MIN) for a back-charge — service
});

// POST /defects/:id/comments
export const defectCommentSchema = z.object({ message: z.string().trim().min(1, "Write a comment").max(2000) });

// POST /defects/:id/photos — the text fields next to the files (multipart: "" = not given)
export const defectPhotoUploadSchema = z.object({
    kind: z.enum(DEFECT_PHOTO_KINDS, { error: "Choose Reported, Inspection or Rectified" }),
    inspectionId: z.preprocess((v) => (v === "" ? undefined : v), z.uuid().optional()),
});

// GET /defects?status=A,B&buildingId=&unitId=&vendorId=&dlpPeriodId=&categoryId=&severity=&eligibility=&overdue=true&search=
export const defectFilterSchema = z.object({
    status: z
        .string()
        .optional()
        .transform((value, ctx) => {
            if (!value) return undefined;
            const list = value.split(",").map((s) => s.trim());
            const unknown = list.filter((s) => !(DEFECT_STATUSES as readonly string[]).includes(s));
            if (unknown.length) ctx.addIssue({ code: "custom", message: `Unknown status: ${unknown.join(", ")}` });
            return list as Status[];
        }),
    buildingId: z.uuid().optional(),
    unitId: z.uuid().optional(),
    vendorId: z.uuid().optional(), // contractor
    dlpPeriodId: z.uuid().optional(),
    categoryId: z.uuid().optional(),
    severity: z.enum(DEFECT_SEVERITIES).optional(),
    eligibility: z.enum(["eligible", "not-eligible", "pending"]).optional(), // pending = not assessed yet
    overdue: z.enum(["true", "false"]).optional(),
    open: z.enum(["true"]).optional(), // not final (dashboard links)
    search: z.string().trim().max(100).optional(), // code, title, reporter
});

// Shared by the service: an override / back-charge reason long enough?
export const hasReason = (reason?: string | null) => (reason?.trim().length ?? 0) >= OVERRIDE_REASON_MIN;

// TypeScript types made from the schemas
export type DefectDto = z.infer<typeof defectSchema>;
export type DefectFromRequestDto = z.infer<typeof defectFromRequestSchema>;
export type EligibilityQueryDto = z.infer<typeof eligibilityQuerySchema>;
export type AssessDto = z.infer<typeof assessSchema>;
export type SendDto = z.infer<typeof sendSchema>;
export type InspectionDto = z.infer<typeof inspectionSchema>;
export type OptionalNoteDto = z.infer<typeof optionalNoteSchema>;
export type ReopenDto = z.infer<typeof reopenSchema>;
export type CancelDto = z.infer<typeof cancelSchema>;
export type ConvertDefectDto = z.infer<typeof convertDefectSchema>;
export type DefectCommentDto = z.infer<typeof defectCommentSchema>;
export type DefectPhotoUploadDto = z.infer<typeof defectPhotoUploadSchema>;
export type DefectFilterDto = z.infer<typeof defectFilterSchema>;
