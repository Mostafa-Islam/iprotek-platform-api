/**
 * File: src/services/inspections/inspection.schema.ts
 * Purpose: Rules for the move-in / move-out form routes (Step 43): make one by hand, save the whole form, upload a photo of an item or
 *          a meter, a drawn signature (PNG + name), close without the resident, cancel, use a damage.
 */
import { z } from "zod";

export const INSPECTION_STATUSES = ["OPEN", "SIGNED", "UNSIGNED", "CANCELLED"] as const;
export const INSPECTION_KINDS = ["MOVE_IN", "MOVE_OUT"] as const;
export const CONDITIONS = ["GOOD", "FAIR", "DAMAGED"] as const;
export const PARTIES = ["STAFF", "RESIDENT"] as const;

export const newInspectionSchema = z.object({ stayId: z.uuid("Choose the resident"), kind: z.enum(INSPECTION_KINDS) });

// PATCH = the whole form: a missing line is removed, a line without id is new
export const inspectionFormSchema = z.object({
    inspectedOn: z.iso.date("Use the format YYYY-MM-DD").nullish(),
    notes: z.string().trim().max(2000).nullish(),
    items: z
        .array(
            z.object({
                id: z.uuid().nullish(),
                room: z.string().trim().min(1, "Type the room").max(60),
                name: z.string().trim().min(1, "Type the item").max(100),
                condition: z.enum(CONDITIONS).nullish(),
                note: z.string().trim().max(500).nullish(),
            }),
        )
        .min(1, "Keep at least one item")
        .max(300),
    meters: z
        .array(z.object({ type: z.enum(["ELECTRICITY", "WATER"]), meterNumber: z.string().trim().max(50).nullish(), reading: z.number("Enter the reading").min(0).max(99_999_999_999).multipleOf(0.001, "At most 3 decimals").nullish() }))
        .max(2)
        .refine((m) => new Set(m.map((x) => x.type)).size === m.length, "One line per meter"),
    keys: z
        .array(z.object({ name: z.string().trim().min(1, "Type a name").max(60), count: z.int().min(0).max(999).nullish() }))
        .max(30)
        .refine((k) => new Set(k.map((x) => x.name.toLowerCase())).size === k.length, "A key is there twice"),
});

// Text fields next to the files (multipart)
const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);
export const photoTargetSchema = z
    .object({ itemId: z.preprocess(emptyToUndefined, z.uuid().optional()), meterId: z.preprocess(emptyToUndefined, z.uuid().optional()) })
    .refine((t) => !!t.itemId !== !!t.meterId, "Choose the item or the meter of the photo");

export const signatureSchema = z.object({ party: z.enum(PARTIES), name: z.string().trim().min(2, "Type the name").max(100) });

export const closeUnsignedSchema = z.object({ reason: z.string().trim().min(10, "Give a reason of at least 10 characters").max(500) });
export const cancelInspectionSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(500) });

export const deductionSchema = z.object({ amount: z.number("Enter an amount").positive("More than 0").max(10_000_000).multipleOf(0.01, "At most 2 decimals"), reason: z.string().trim().min(3, "Say what it is for").max(300) });

export const damageWorkOrderSchema = z.object({
    title: z.string().trim().min(3, "Title is required").max(150),
    description: z.string().trim().max(4000).nullish(),
    categoryId: z.uuid().nullish(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).nullish(),
});

export const inspectionFilterSchema = z.object({
    status: z.enum(INSPECTION_STATUSES).optional(),
    kind: z.enum(INSPECTION_KINDS).optional(),
    buildingId: z.uuid().optional(),
    unitId: z.uuid().optional(),
    search: z.string().trim().max(100).optional(),
});

export type NewInspectionDto = z.infer<typeof newInspectionSchema>;
export type InspectionFormDto = z.infer<typeof inspectionFormSchema>;
export type PhotoTargetDto = z.infer<typeof photoTargetSchema>;
export type SignatureDto = z.infer<typeof signatureSchema>;
export type CloseUnsignedDto = z.infer<typeof closeUnsignedSchema>;
export type CancelInspectionDto = z.infer<typeof cancelInspectionSchema>;
export type DeductionDto = z.infer<typeof deductionSchema>;
export type DamageWorkOrderDto = z.infer<typeof damageWorkOrderSchema>;
export type InspectionFilterDto = z.infer<typeof inspectionFilterSchema>;

export const MAX_FORM_PHOTOS = 200; // per form
export const MAX_FORM_PHOTOS_AT_ONCE = 10;
export const MAX_FORM_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_SIGNATURE_BYTES = 300 * 1024;
