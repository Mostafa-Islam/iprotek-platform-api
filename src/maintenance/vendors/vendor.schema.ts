/**
 * File: src/maintenance/vendors/vendor.schema.ts
 * Purpose: Rules for the POST /vendors and PATCH /vendors/:id body, PATCH /vendors/:id/status and the GET filters.
 *          The vendor code (VEN-0001) is NOT in the body: the API generates it.
 *          Qatar rules: a +974 phone has 8 digits; the CR number (Commercial Registration) is digits,
 *          optionally with a branch ("12345/2").
 */
import { z } from "zod";

export const vendorSchema = z
    .object({
        name: z.string().trim().min(2).max(100),
        contactPerson: z.string().trim().max(100).nullish(),
        phone: z.string().trim().min(7).max(30), // "+974 44123456" (stored as the front end joins it)
        email: z.email("Enter a valid email address").nullish(),
        crNumber: z
            .string()
            .trim()
            .regex(/^\d{1,10}(\/\d{1,3})?$/, "CR number: digits, optionally with a branch (e.g. 123456/1)")
            .nullish()
            .or(z.literal("")),
        serviceIds: z.array(z.uuid()).max(30), // WORK_ORDER categories (HVAC, Plumbing…)
        address: z.string().trim().max(300).nullish(),
        notes: z.string().trim().max(1000).nullish(),
    })
    .superRefine((d, ctx) => {
        // Qatar numbers have 8 digits (same rule as config/qatar.ts on the front end)
        const [code, ...rest] = d.phone.split(" ");
        if (code === "+974" && rest.join("").replace(/\D/g, "").length !== 8) {
            ctx.addIssue({ code: "custom", path: ["phone"], message: "Qatar numbers have 8 digits" });
        }
    });

// Body of PATCH /vendors/:id/status
export const vendorStatusSchema = z.object({ status: z.enum(["ACTIVE", "INACTIVE"]) });

// GET /vendors?serviceId=&status=&search= (all optional)
export const vendorFilterSchema = z.object({
    serviceId: z.uuid().optional(),
    status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
    search: z.string().trim().max(100).optional(),
});

// TypeScript types made from the schemas
export type VendorDto = z.infer<typeof vendorSchema>;
export type VendorStatusDto = z.infer<typeof vendorStatusSchema>;
export type VendorFilterDto = z.infer<typeof vendorFilterSchema>;
