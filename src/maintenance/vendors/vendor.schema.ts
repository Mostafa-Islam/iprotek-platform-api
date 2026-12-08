/**
 * File: src/maintenance/vendors/vendor.schema.ts
 * Purpose: Rules for the POST /vendors and PATCH /vendors/:id body, PATCH /vendors/:id/status and the GET filters.
 *          The vendor code (VEN-0001) is NOT in the body: the API generates it.
 *          Qatar rules: the phone rule from src/common/qatar.ts (+974 = 8 digits); the CR number (Commercial Registration) is digits,
 *          optionally with a branch ("12345/2").
 */
import { z } from "zod";
import { checkPhone } from "../../common/qatar.js";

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
    // "+974 44123456": country code, space, 7–12 digits; +974 = 8 digits
    .superRefine((d, ctx) => checkPhone(d.phone, ctx));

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
