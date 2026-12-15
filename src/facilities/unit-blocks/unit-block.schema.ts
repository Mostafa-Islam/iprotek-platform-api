/**
 * File: src/facilities/unit-blocks/unit-block.schema.ts
 * Purpose: Rules for "bookings blocked" on a unit (defaulters, #11): POST /facility-unit-blocks and the list filter (?source=).
 */
import { z } from "zod";

export const BLOCK_SOURCES = ["MANUAL", "ARREARS"] as const;

export const unitBlockSchema = z.object({
    unitId: z.uuid("Choose a unit"),
    reason: z.string().trim().min(3, "Give a reason").max(500), // shown to the resident when they try to book
});

// GET /facility-unit-blocks?source=MANUAL|ARREARS (by hand / rent overdue)
export const unitBlockFilterSchema = z.object({ source: z.enum(BLOCK_SOURCES).optional() });

export type UnitBlockFilterDto = z.infer<typeof unitBlockFilterSchema>;
export type UnitBlockDto = z.infer<typeof unitBlockSchema>;
