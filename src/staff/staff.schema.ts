/**
 * File: src/staff/staff.schema.ts
 * Purpose: Rules for the POST /staff and PATCH /staff/:id body, PATCH /staff/:id/status,
 *          and the GET /staff filters. Optional fields accept null = "clear this field".
 *          The employee ID (EMP-0001) is NOT in the body: the API generates it.
 */
import { z } from "zod";

// Skills a staff member can have (same list as features/staff/types.ts on the front end)
export const STAFF_SKILLS = ["Electrical", "Plumbing", "HVAC", "Carpentry", "Painting", "Cleaning", "Fire Safety", "Elevator", "General"] as const;

export const staffSchema = z
    .object({
        name: z.string().trim().min(2).max(100),
        jobTitle: z.string().trim().min(2).max(60),
        department: z.string().trim().min(2).max(60),
        phone: z.string().trim().min(7).max(30), // e.g. "+974 55123456"
        email: z.email("Enter a valid email address").nullish(),
        idType: z.string().trim().max(30).nullish(),
        idNumber: z.string().trim().max(30).nullish(),
        skills: z.array(z.enum(STAFF_SKILLS)).max(STAFF_SKILLS.length),
        buildingIds: z.array(z.uuid()).max(200), // where they work (may be empty)
    })
    .superRefine((d, ctx) => {
        // QID is 11 digits
        if (d.idType === "QID" && !/^\d{11}$/.test(d.idNumber ?? "")) {
            ctx.addIssue({ code: "custom", path: ["idNumber"], message: "QID must be 11 digits" });
        }
    });

// Body of PATCH /staff/:id/status
export const staffStatusSchema = z.object({ status: z.enum(["ACTIVE", "INACTIVE"]) });

// GET /staff?buildingId=&skill=&status= (all optional)
export const staffFilterSchema = z.object({
    buildingId: z.uuid().optional(),
    skill: z.enum(STAFF_SKILLS).optional(),
    status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

// Body of POST /staff/:id/portal-access: the role of the new login (the form preselects Technician)
export const portalAccessSchema = z.object({ roleId: z.uuid("Select a role") });

// TypeScript types made from the schemas
export type StaffDto = z.infer<typeof staffSchema>;
export type StaffStatusDto = z.infer<typeof staffStatusSchema>;
export type StaffFilterDto = z.infer<typeof staffFilterSchema>;
export type PortalAccessDto = z.infer<typeof portalAccessSchema>;
