/**
 * File: src/audit/audit.schema.ts
 * Purpose: Query filters of the audit log routes (GET /audit-logs, /audit-logs/export).
 *          Dates are plain dates in the company time zone (YYYY-MM-DD).
 */
import { z } from "zod";

export const AUDIT_ACTOR_TYPES = ["ADMIN", "STAFF", "RESIDENT", "PLATFORM", "SUPPORT", "SYSTEM"] as const;
export const AUDIT_ACTIONS = [
    "CREATE", "UPDATE", "DELETE", "STATUS_CHANGE", "ASSIGN", "CONVERT", "REJECT",
    "STOCK_MOVEMENT", "IMPORT", "EXPORT", "LOGIN", "PORTAL_ACCESS", "SUPPORT_VISIT",
] as const;

const plainDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD");

// Filters shared by the list and the export
export const auditFilterSchema = z
    .object({
        from: plainDate.optional(),
        to: plainDate.optional(),
        actorType: z.enum(AUDIT_ACTOR_TYPES).optional(),
        actorId: z.uuid().optional(),
        entityType: z.string().trim().max(40).optional(),
        action: z.enum(AUDIT_ACTIONS).optional(),
        q: z.string().trim().max(100).optional(), // code (WO-000123) or words of the summary
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
    })
    .refine((f) => !f.from || !f.to || f.from <= f.to, { message: "The end date must be on or after the start date", path: ["to"] });

export type AuditFilterDto = z.infer<typeof auditFilterSchema>;

// GET /audit-logs/entity/:type/:id
export const auditEntityTypeSchema = z.string().regex(/^[a-z-]{1,40}$/, "Unknown entity type");
