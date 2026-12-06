/**
 * File: src/roles/role.schema.ts
 * Purpose: Rules for the POST /roles body (full role) and PATCH /roles/:id (any subset).
 *          Permission names must exist in src/auth/permission-list.ts.
 */
import { z } from "zod";
import { isKnownPermission } from "../auth/permission-list.js";

export const createRoleSchema = z.object({
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(1000),
    enabled: z.boolean(),
    scope: z.enum(["all", "assigned", "own"]),
    // Only names from src/auth/permission-list.ts (or "*") → 400 "Unknown permission: foo.view"
    permissions: z
        .array(z.string().min(1).refine(isKnownPermission, { error: (iss) => `Unknown permission: ${String(iss.input)}` }))
        .min(1, "Select at least one permission"),
});

// Edit: every field optional → the Edit form sends all, the Enable/Disable menu sends { enabled }
export const updateRoleSchema = createRoleSchema.partial();

export type CreateRoleDto = z.infer<typeof createRoleSchema>;
export type UpdateRoleDto = z.infer<typeof updateRoleSchema>;