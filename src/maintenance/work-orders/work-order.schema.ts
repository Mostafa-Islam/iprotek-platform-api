/**
 * File: src/maintenance/work-orders/work-order.schema.ts
 * Purpose: Rules for the work-order bodies and the list filters:
 *          POST / PATCH /work-orders (incl. the vendor), POST /work-orders/:id/status, POST /work-orders/:id/comments,
 *          GET /work-orders?…  Optional fields accept null = "clear this field".
 *          Which fields are required / disabled depends on the company's work-order settings
 *          → checked in the service (applyFieldRules), not here.
 */
import { z } from "zod";

// Same values as the enums in schema.prisma
export const WORK_ORDER_PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
export const WORK_ORDER_STATUSES = ["OPEN", "IN_PROGRESS", "ON_HOLD", "COMPLETED", "CLOSED", "CANCELLED"] as const;
type Status = (typeof WORK_ORDER_STATUSES)[number];

// "2026-03-01" (no time)
const date = z.iso.date("Use the format YYYY-MM-DD").nullish();

export const workOrderSchema = z.object({
    title: z.string().trim().min(3).max(150),
    description: z.string().trim().max(4000).nullish(),
    categoryId: z.uuid().nullish(), // a WORK_ORDER category
    priority: z.enum(WORK_ORDER_PRIORITIES).nullish(),
    // Where: building required; level, unit and asset optional (asset must be in the building)
    buildingId: z.uuid("Select a building"),
    levelId: z.uuid().nullish(),
    unitId: z.uuid().nullish(),
    assetId: z.uuid().nullish(),
    dueDate: date,
    // Requester: a resident OR a typed name (never both — checked in the service)
    requesterResidentId: z.uuid().nullish(),
    requesterName: z.string().trim().max(100).nullish(),
    assigneeIds: z.array(z.uuid()).max(20), // active staff of the company (may be empty when a vendor does the work)
    vendorId: z.uuid().nullish(), // external contractor (ACTIVE vendor of the company)
});

// POST /work-orders/:id/status
export const statusChangeSchema = z.object({
    status: z.enum(WORK_ORDER_STATUSES),
    notes: z.string().trim().max(2000).nullish(), // completion notes, or the reason for hold / cancel / reopen
    signatureName: z.string().trim().max(100).nullish(), // on close, when the setting asks for it
    laborHours: z.number().min(0).max(9999).nullish(), // on complete, when labor costs are on
    laborCost: z.number().min(0).max(9_999_999_999).nullish(),
});

// POST /work-orders/:id/comments
export const commentSchema = z.object({ message: z.string().trim().min(1, "Write a comment").max(2000) });

// PATCH /work-orders/:id/tasks/:taskId → tick / untick a checklist item
export const taskToggleSchema = z.object({ done: z.boolean() });

// GET /work-orders?status=OPEN,IN_PROGRESS&priority=…&overdue=true&source=ppm&search=…
export const workOrderFilterSchema = z.object({
    status: z
        .string()
        .optional()
        .transform((value, ctx) => {
            if (!value) return undefined;
            const list = value.split(",").map((s) => s.trim());
            const unknown = list.filter((s) => !(WORK_ORDER_STATUSES as readonly string[]).includes(s));
            if (unknown.length) ctx.addIssue({ code: "custom", message: `Unknown status: ${unknown.join(", ")}` });
            return list as Status[];
        }),
    priority: z.enum(WORK_ORDER_PRIORITIES).optional(),
    categoryId: z.uuid().optional(),
    buildingId: z.uuid().optional(),
    unitId: z.uuid().optional(), // the unit page "Work Orders" tab (Step 31)
    assigneeId: z.uuid().optional(),
    assetId: z.uuid().optional(),
    overdue: z.enum(["true", "false"]).optional(),
    due: z.enum(["today"]).optional(), // due today (company time zone), still open
    completed: z.enum(["month"]).optional(), // completed this month (company time zone), COMPLETED / CLOSED
    checklist: z.enum(["open"]).optional(), // still open with unticked checklist items (PPM)
    source: z.enum(["ppm", "manual"]).optional(), // made by a PPM plan or by hand
    ppmPlanId: z.uuid().optional(),
    vendorId: z.uuid().optional(),
    search: z.string().trim().max(100).optional(),
});

// ---------- Photos (Step 29) ----------

// Photo limits (also used by the upload interceptor); file checks: common/storage/uploads.ts
export const MAX_WORK_ORDER_PHOTOS = 10;
export const MAX_WORK_ORDER_PHOTO_BYTES = 5 * 1024 * 1024;

// Same values as the WorkOrderPhotoKind enum
export const WORK_ORDER_PHOTO_KINDS = ["BEFORE", "AFTER", "OTHER"] as const;

// POST /work-orders/:id/photos — the text field next to the files (multipart)
export const photoUploadSchema = z.object({
    kind: z.enum(WORK_ORDER_PHOTO_KINDS, { error: "Choose Before, After or Other" }),
});

// TypeScript types made from the schemas
export type WorkOrderDto = z.infer<typeof workOrderSchema>;
export type StatusChangeDto = z.infer<typeof statusChangeSchema>;
export type CommentDto = z.infer<typeof commentSchema>;
export type TaskToggleDto = z.infer<typeof taskToggleSchema>;
export type WorkOrderFilterDto = z.infer<typeof workOrderFilterSchema>;
export type PhotoUploadDto = z.infer<typeof photoUploadSchema>;
