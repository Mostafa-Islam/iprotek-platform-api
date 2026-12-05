/**
 * File: src/locations/buildings/update-building.schema.ts
 * Purpose: Shape and rules of the PATCH /buildings/:id body (Edit Building).
 *          Code, levels and units are NOT here: they can't be changed with this route
 *          (zod drops unknown keys, so sending "code" changes nothing).
 */
import { z } from "zod";

export const updateBuildingSchema = z.object({
    name: z.string().trim().min(2).max(120),
    nameAr: z.string().trim().max(120).nullable().optional(), // null / "" clears it
    type: z.string().trim().min(1).max(30),
    status: z.enum(["ACTIVE", "INACTIVE"]),

    // Qatar address (null clears a field)
    city: z.string().trim().max(60).nullable().optional(),
    zone: z.string().trim().max(10).nullable().optional(),
    street: z.string().trim().max(60).nullable().optional(),
    buildingNo: z.string().trim().max(10).nullable().optional(),

    // GPS (null clears it)
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
});

// TypeScript type made from the schema
export type UpdateBuildingDto = z.infer<typeof updateBuildingSchema>;
