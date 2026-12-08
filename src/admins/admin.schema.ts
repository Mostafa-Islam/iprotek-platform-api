/**
 * File: src/admins/admin.schema.ts
 * Purpose: Rules for the POST /admins and PATCH /admins/:id body.
 *          Optional fields accept null = "clear this field".
 *          Qatar rules (phone, QID, ID type + number) from src/common/qatar.ts.
 */
import { z } from "zod";
import { checkQatarRules, idTypeField } from "../common/qatar.js";

export const adminSchema = z
    .object({
        name: z.string().trim().min(2).max(100),
        email: z.email(),
        jobTitle: z.string().trim().max(100).nullish(),
        phone: z.string().trim().max(30).nullish(),
        idType: idTypeField,
        idNumber: z.string().trim().max(30).nullish(),
        roleId: z.uuid("Select a role"),
        buildingIds: z.array(z.uuid()),
        tags: z.array(z.string().trim().max(30)).max(10),
    })
    // +974 = 8 digits, QID = 11 digits, ID type and number together
    .superRefine(checkQatarRules);

export type AdminDto = z.infer<typeof adminSchema>;