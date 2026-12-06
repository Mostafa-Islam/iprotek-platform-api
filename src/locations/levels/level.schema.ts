/**
 * File: src/locations/levels/level.schema.ts
 * Purpose: Shape and rules of the level bodies.
 *          POST  /levels      → createLevelSchema (level + its units; the front end builds codes and numbers)
 *          PATCH /levels/:id  → updateLevelSchema (name only; code and sortOrder can't change)
 *          Also exports unitItemSchema (one unit), reused by unit.schema.ts.
 */
import { z } from "zod";

// One unit or common area (number is unique per building)
export const unitItemSchema = z.object({
    number: z.string().trim().min(1).max(30),
    category: z.enum(["UNIT", "AREA"]),
    type: z.string().trim().min(1).max(30), // apartment, office, parking, lobby…
    areaSqm: z.number().positive().max(99_999_999).optional(),
});

export const createLevelSchema = z.object({
    buildingId: z.uuid(),
    code: z.string().trim().min(1).max(10), // B1, G, 03, R — unique per building
    name: z.string().trim().min(1).max(60),
    sortOrder: z.number().int(),
    units: z.array(unitItemSchema).max(500), // empty = "Empty level"
});

export const updateLevelSchema = z.object({
    name: z.string().trim().min(1).max(60),
});

// TypeScript types made from the schemas
export type UnitItemDto = z.infer<typeof unitItemSchema>;
export type CreateLevelDto = z.infer<typeof createLevelSchema>;
export type UpdateLevelDto = z.infer<typeof updateLevelSchema>;
