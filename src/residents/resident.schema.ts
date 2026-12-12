/**
 * File: src/residents/resident.schema.ts
 * Purpose: Rules for the POST /residents and PATCH /residents/:id body, and PATCH /residents/:id/status.
 *          Optional fields accept null = "clear this field". Dates are "YYYY-MM-DD".
 *          The building is NOT in the body: it is taken from the unit.
 *          Qatar rules (phone, QID, ID type + number) from src/common/qatar.ts.
 *          Stays (Step 31): moveDate = the day of a move to another unit (edit; default today), moveOutDate = the
 *          move-out day of an inactive resident (edit) or of a deactivation (status). The service checks them
 *          against today and the stay's move-in (stay-rules.ts).
 */
import { z } from "zod";
import { checkQatarRules, idTypeField } from "../common/qatar.js";

// Same values as the ResidentType enum in schema.prisma
export const RESIDENT_TYPES = ["owner", "member", "master_tenant", "tenant_member"] as const;

// Only tenants have a lease
export const TENANT_TYPES: readonly string[] = ["master_tenant", "tenant_member"];

// "2026-03-01" (no time)
const date = z.iso.date("Use the format YYYY-MM-DD").nullish();

export const residentSchema = z
    .object({
        unitId: z.uuid("Select a unit"),
        type: z.enum(RESIDENT_TYPES),
        name: z.string().trim().min(2).max(100),
        email: z.email("Enter a valid email address").nullish(),
        phone: z.string().trim().min(7).max(30), // e.g. "+974 55123456"
        idType: idTypeField,
        idNumber: z.string().trim().max(30).nullish(),
        tags: z.array(z.string().trim().max(30)).max(10),
        appMember: z.boolean(),
        moveInDate: date,
        leaseStart: date,
        leaseEnd: date,
        moveDate: date, // edit only: when the unit changes (closes the old stay, opens the new one)
        moveOutDate: date, // edit only: corrects the last stay of an INACTIVE resident
    })
    .superRefine((d, ctx) => {
        // +974 = 8 digits, QID = 11 digits, ID type and number together
        checkQatarRules(d, ctx);
        // Lease dates only for tenants
        const isTenant = TENANT_TYPES.includes(d.type);
        if (!isTenant && (d.leaseStart || d.leaseEnd)) {
            ctx.addIssue({ code: "custom", path: ["leaseStart"], message: "Lease dates are only for tenants" });
        }
        // Lease must end after it starts ("YYYY-MM-DD" strings compare correctly)
        if (d.leaseStart && d.leaseEnd && d.leaseEnd <= d.leaseStart) {
            ctx.addIssue({ code: "custom", path: ["leaseEnd"], message: "Lease end must be after lease start" });
        }
    });

// Body of PATCH /residents/:id/status (PENDING is set by the app invitation later, not by hand)
// moveOutDate: only with INACTIVE (default today)
export const residentStatusSchema = z
    .object({ status: z.enum(["ACTIVE", "INACTIVE"]), moveOutDate: z.iso.date("Use the format YYYY-MM-DD").optional() })
    .refine((d) => d.status === "INACTIVE" || !d.moveOutDate, { message: "A move-out date is only for deactivating", path: ["moveOutDate"] });

// Body of POST /residents/:id/portal-access: the role of the new login (the form preselects Requester)
export const portalAccessSchema = z.object({ roleId: z.uuid("Select a role") });

// TypeScript types made from the schemas
export type ResidentDto = z.infer<typeof residentSchema>;
export type ResidentStatusDto = z.infer<typeof residentStatusSchema>;
export type PortalAccessDto = z.infer<typeof portalAccessSchema>;

// GET /residents?documents=expiring|expired lives in documents/resident-document.schema.ts (documentAlertFilterSchema)

// GET /residents?status= (optional): ACTIVE / INACTIVE / PENDING (dashboard "active residents" link)
export const residentStatusFilterSchema = z.enum(["ACTIVE", "INACTIVE", "PENDING"]).optional();
export type ResidentStatusFilter = z.infer<typeof residentStatusFilterSchema>;
