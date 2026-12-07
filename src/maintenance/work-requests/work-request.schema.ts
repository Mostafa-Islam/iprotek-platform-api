/**
 * File: src/maintenance/work-requests/work-request.schema.ts
 * Purpose: Rules for the work-request bodies and the list filters:
 *          POST / PATCH /work-requests, POST /work-requests/:id/reject, GET /work-requests?…
 *          (POST /work-requests/:id/convert uses the work-order body: workOrderSchema.)
 *          Photos are sent separately (multipart) and checked by their magic bytes in the service.
 */
import { z } from "zod";
import { WORK_ORDER_PRIORITIES } from "../work-orders/work-order.schema.js";

// Same values as the WorkRequestStatus enum
export const WORK_REQUEST_STATUSES = ["SUBMITTED", "APPROVED", "REJECTED", "CONVERTED", "CANCELLED"] as const;
type Status = (typeof WORK_REQUEST_STATUSES)[number];

// Photo limits (also used by the upload interceptor)
export const MAX_PHOTOS = 5;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

export const workRequestSchema = z.object({
    title: z.string().trim().min(3).max(150),
    description: z.string().trim().min(10, "Describe the problem (at least 10 characters)").max(4000),
    categoryId: z.uuid().nullish(), // a WORK_ORDER category
    priority: z.enum(WORK_ORDER_PRIORITIES).nullish(), // the requester's suggestion
    // Where: building required; level / unit optional (a resident: their unit or a common area)
    buildingId: z.uuid("Select a building"),
    levelId: z.uuid().nullish(),
    unitId: z.uuid().nullish(),
});

// POST /work-requests/:id/reject
export const rejectSchema = z.object({ reason: z.string().trim().min(5, "Give a reason (at least 5 characters)").max(1000) });

// GET /work-requests?status=SUBMITTED,APPROVED&buildingId=&categoryId=&priority=&search=
export const workRequestFilterSchema = z.object({
    status: z
        .string()
        .optional()
        .transform((value, ctx) => {
            if (!value) return undefined;
            const list = value.split(",").map((s) => s.trim());
            const unknown = list.filter((s) => !(WORK_REQUEST_STATUSES as readonly string[]).includes(s));
            if (unknown.length) ctx.addIssue({ code: "custom", message: `Unknown status: ${unknown.join(", ")}` });
            return list as Status[];
        }),
    buildingId: z.uuid().optional(),
    categoryId: z.uuid().optional(),
    priority: z.enum(WORK_ORDER_PRIORITIES).optional(),
    search: z.string().trim().max(100).optional(),
});

// TypeScript types made from the schemas
export type WorkRequestDto = z.infer<typeof workRequestSchema>;
export type RejectDto = z.infer<typeof rejectSchema>;
export type WorkRequestFilterDto = z.infer<typeof workRequestFilterSchema>;
