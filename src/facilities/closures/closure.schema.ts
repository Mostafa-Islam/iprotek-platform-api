/**
 * File: src/facilities/closures/closure.schema.ts
 * Purpose: Rules for closures (Step 37): POST /facility-closures, POST /facility-closures/:id/resolve,
 *          GET /facility-closures?… — times in the company time zone, 15-minute steps (checked by the service).
 */
import { z } from "zod";

// POST /facility-closures → ONE facility or every facility of a building
export const closureSchema = z
    .object({
        facilityId: z.uuid().nullish(),
        buildingId: z.uuid().nullish(),
        startDate: z.iso.date("Use the format YYYY-MM-DD"),
        startTime: z.string().trim().default("00:00"),
        endDate: z.iso.date("Use the format YYYY-MM-DD"),
        endTime: z.string().trim().default("24:00"), // "24:00" = the end of that day
        reason: z.string().trim().min(3, "Give a reason").max(500),
    })
    .superRefine((v, ctx) => {
        if (!!v.facilityId === !!v.buildingId) ctx.addIssue({ code: "custom", path: ["facilityId"], message: "Choose a facility, or a building for all its facilities" });
    });

// POST /facility-closures/:id/resolve → the open bookings it covers: cancel them (reason) or keep them (note)
export const resolveSchema = z.object({
    action: z.enum(["cancel", "keep"]),
    bookingIds: z.array(z.uuid()).max(500).optional(), // empty / missing = every flagged booking of this closure
    note: z.string().trim().min(3, "Give a reason").max(1000),
});

// GET /facility-closures?facilityId=&buildingId=&past=1
export const closureFilterSchema = z.object({
    facilityId: z.uuid().optional(),
    buildingId: z.uuid().optional(),
    past: z.enum(["1"]).optional(), // include ended closures
});

export type ClosureDto = z.infer<typeof closureSchema>;
export type ResolveDto = z.infer<typeof resolveSchema>;
export type ClosureFilterDto = z.infer<typeof closureFilterSchema>;
