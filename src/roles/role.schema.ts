/**
 * File: src/roles/role.schema.ts
 * Purpose: Rules for the POST /roles body (full role) and PATCH /roles/:id (any subset).
 */
import { z } from "zod";

export const createRoleSchema = z.object({
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(1000),
    enabled: z.boolean(),
    scope: z.enum(["all", "assigned", "own"]),
    permissions: z.array(z.string().min(1)).min(1, "Select at least one permission"),
});

// Edit: every field optional → the Edit form sends all, the Enable/Disable menu sends { enabled }
export const updateRoleSchema = createRoleSchema.partial();

export type CreateRoleDto = z.infer<typeof createRoleSchema>;
export type UpdateRoleDto = z.infer<typeof updateRoleSchema>;