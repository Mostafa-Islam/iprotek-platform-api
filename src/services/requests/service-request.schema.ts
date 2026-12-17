/**
 * File: src/services/requests/service-request.schema.ts
 * Purpose: Rules for the service request bodies and filters (Step 43): a resident's order, the office's order for a resident, approve /
 *          reject / assign / start / done / cancel / charge, office notes, GET /service-requests?…
 *          The time rules are checked by service-rules.ts in the service.
 */
import { z } from "zod";
import { SERVICE_CATEGORIES } from "../catalogue/service.schema.js";

export const REQUEST_STATUSES = ["REQUESTED", "APPROVED", "REJECTED", "SCHEDULED", "IN_PROGRESS", "DONE", "CANCELLED"] as const;
export const REQUEST_VIEWS = ["to-approve", "to-assign", "today", "upcoming"] as const;

const note = z.string().trim().max(1000);

const order = {
    serviceId: z.uuid("Choose a service"),
    date: z.iso.date("Use the format YYYY-MM-DD"),
    start: z.string().trim(),
    notes: note.nullish(),
    carPlate: z.string().trim().max(20).nullish(),
    parkingSpot: z.string().trim().max(50).nullish(),
};

export const myOrderSchema = z.object(order);
export const officeOrderSchema = z.object({ ...order, residentId: z.uuid("Choose the resident"), officeNotes: note.nullish() });

export const reasonSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(1000) });
export const doneSchema = z.object({ notes: note.nullish() });
export const notesSchema = z.object({ officeNotes: note.nullish() });
export const chargeSchema = z.object({ charged: z.boolean() });

// Exactly one of the two
export const assignSchema = z.object({ staffId: z.uuid().nullish(), vendorId: z.uuid().nullish() }).refine((a) => !!a.staffId !== !!a.vendorId, "Choose a staff member or a vendor");

export const requestFilterSchema = z.object({
    view: z.enum(REQUEST_VIEWS).optional(),
    status: z.enum(REQUEST_STATUSES).optional(),
    serviceId: z.uuid().optional(),
    category: z.enum(SERVICE_CATEGORIES).optional(),
    buildingId: z.uuid().optional(),
    unitId: z.uuid().optional(),
    staffId: z.uuid().optional(),
    vendorId: z.uuid().optional(),
    charged: z.enum(["yes", "no"]).optional(), // paid services; no = done and not charged yet
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    search: z.string().trim().max(100).optional(),
});

export type MyOrderDto = z.infer<typeof myOrderSchema>;
export type OfficeOrderDto = z.infer<typeof officeOrderSchema>;
export type ReasonDto = z.infer<typeof reasonSchema>;
export type DoneDto = z.infer<typeof doneSchema>;
export type NotesDto = z.infer<typeof notesSchema>;
export type ChargeDto = z.infer<typeof chargeSchema>;
export type AssignDto = z.infer<typeof assignSchema>;
export type RequestFilterDto = z.infer<typeof requestFilterSchema>;

export const MAX_REQUEST_PHOTOS = 10;
export const MAX_REQUEST_PHOTO_BYTES = 5 * 1024 * 1024;
