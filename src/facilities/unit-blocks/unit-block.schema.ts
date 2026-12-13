/**
 * File: src/facilities/unit-blocks/unit-block.schema.ts
 * Purpose: Rules for "bookings blocked" on a unit (Step 37, defaulters hook #11): POST /facility-unit-blocks.
 */
import { z } from "zod";

export const unitBlockSchema = z.object({
    unitId: z.uuid("Choose a unit"),
    reason: z.string().trim().min(3, "Give a reason").max(500), // shown to the resident when they try to book
});

export type UnitBlockDto = z.infer<typeof unitBlockSchema>;
