/**
 * File: src/locations/buildings/create-building.schema.ts
 * Purpose: Shape and rules of the POST /buildings body.
 */
import { z } from "zod";

// One unit or common area
const unitSchema = z.object({
    number: z.string().trim().min(1).max(30),
    category: z.enum(["UNIT", "AREA"]),
    type: z.string().trim().min(1).max(30),
});

// One level with its units
const levelSchema = z.object({
    code: z.string().trim().min(1).max(10),
    name: z.string().trim().min(1).max(60),
    sortOrder: z.number().int(),
    units: z.array(unitSchema),
});

export const createBuildingSchema = z.object({
    code: z.string().trim().min(2).max(20),
    name: z.string().trim().min(2).max(120),
    nameAr: z.string().trim().max(120).optional(),
    type: z.string().trim().min(1).max(30),
    city: z.string().trim().max(60).optional(),
    zone: z.string().trim().max(10).optional(),
    street: z.string().trim().max(60).optional(),
    buildingNo: z.string().trim().max(10).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    levels: z.array(levelSchema).min(1, "At least one level"),
});

// TypeScript type made from the schema
export type CreateBuildingDto = z.infer<typeof createBuildingSchema>;