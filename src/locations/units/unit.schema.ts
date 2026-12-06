/**
 * File: src/locations/units/unit.schema.ts
 * Purpose: Shape and rules of the unit bodies.
 *          POST  /units      → createUnitsSchema (bulk: many units on one or more levels of one building)
 *          PATCH /units/:id  → updateUnitSchema  (number, type, category, area; level can't change)
 */
import { z } from "zod";
import { unitItemSchema } from "../levels/level.schema.js";

export const createUnitsSchema = z.object({
    buildingId: z.uuid(),
    // Each unit says which level it goes on (must be a level of buildingId)
    units: z.array(unitItemSchema.extend({ levelId: z.uuid() })).min(1, "At least one unit").max(500),
});

export const updateUnitSchema = z.object({
    number: z.string().trim().min(1).max(30),
    type: z.string().trim().min(1).max(30),
    category: z.enum(["UNIT", "AREA"]),
    areaSqm: z.number().positive().max(99_999_999).nullable(), // null clears it
});

// TypeScript types made from the schemas
export type CreateUnitsDto = z.infer<typeof createUnitsSchema>;
export type UpdateUnitDto = z.infer<typeof updateUnitSchema>;
