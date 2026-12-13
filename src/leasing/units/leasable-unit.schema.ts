/**
 * File: src/leasing/units/leasable-unit.schema.ts
 * Purpose: Rules for PUT /leasing/units/:unitId (the leasing data of one unit) and GET /leasing/units filters.
 *          Area is NOT here: it is the core unit's areaSqm.
 */
import { z } from "zod";
import { money, note } from "../leasing.schema.js";

export const FURNISHINGS = ["UNFURNISHED", "SEMI_FURNISHED", "FURNISHED"] as const;

// Leasing state of a unit (computed by the service): leased = an ACTIVE lease today; under-offer = a submitted offer or a
// draft / signed lease; off-market = marked not leasable; vacant = leasable and none of those
export const UNIT_LEASING_STATES = ["LEASED", "UNDER_OFFER", "VACANT", "OFF_MARKET"] as const;

export const leasableUnitSchema = z.object({
    leasable: z.boolean(),
    askingRent: money.nullish(), // QAR per month
    furnishing: z.enum(FURNISHINGS),
    parkingSpaces: z.int("Whole number").min(0, "0 or more").max(50, "At most 50"),
    notes: note.nullish(),
});

// GET /leasing/units?buildingId=&state=&search=
export const leasableUnitFilterSchema = z.object({
    buildingId: z.uuid().optional(),
    state: z.enum(UNIT_LEASING_STATES).optional(),
    search: z.string().trim().max(100).optional(),
});

export type LeasableUnitDto = z.infer<typeof leasableUnitSchema>;
export type LeasableUnitFilterDto = z.infer<typeof leasableUnitFilterSchema>;
