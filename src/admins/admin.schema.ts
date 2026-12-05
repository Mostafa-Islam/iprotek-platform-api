/**
 * File: src/admins/admin.schema.ts
 * Purpose: Rules for the POST /admins and PATCH /admins/:id body.
 *          Optional fields accept null = "clear this field".
 */
import { z } from "zod";

export const adminSchema = z.object({
    name: z.string().trim().min(2).max(100),
    email: z.email(),
    jobTitle: z.string().trim().max(100).nullish(),
    phone: z.string().trim().max(30).nullish(),
    idType: z.string().trim().max(30).nullish(),
    idNumber: z.string().trim().max(30).nullish(),
    roleId: z.uuid("Select a role"),
    buildingIds: z.array(z.uuid()),
    tags: z.array(z.string().trim().max(30)).max(10),
});

export type AdminDto = z.infer<typeof adminSchema>;