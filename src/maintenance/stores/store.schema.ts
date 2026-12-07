/**
 * File: src/maintenance/stores/store.schema.ts
 * Purpose: Rules for the POST /stores and PATCH /stores/:id body (Settings → Stores).
 *          The place is optional (a van or an off-site store has none); when given it follows the
 *          usual rule: building → level → unit / common area (UnitsService.assertPlace).
 */
import { z } from "zod";

export const storeSchema = z.object({
    name: z.string().trim().min(2).max(60), // unique per company (any case)
    buildingId: z.uuid().nullish(),
    levelId: z.uuid().nullish(),
    unitId: z.uuid().nullish(),
    notes: z.string().trim().max(500).nullish(),
    status: z.enum(["ACTIVE", "INACTIVE"]),
});

// TypeScript type made from the schema
export type StoreDto = z.infer<typeof storeSchema>;
