/**
 * File: src/admins/admin.schema.ts
 * Purpose: Rules for the POST /admins body.
 */
import { z } from "zod";

export const createAdminSchema = z.object({
    name: z.string().trim().min(2).max(100),
    email: z.email(),
    jobTitle: z.string().trim().max(100).optional(),
    phone: z.string().trim().max(30).optional(),
    idType: z.string().trim().max(30).optional(),
    idNumber: z.string().trim().max(30).optional(),
    roleId: z.uuid("Select a role"),
    buildingIds: z.array(z.uuid()),
    tags: z.array(z.string().trim().max(30)).max(10),
});

export type CreateAdminDto = z.infer<typeof createAdminSchema>;