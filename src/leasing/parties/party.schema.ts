/**
 * File: src/leasing/parties/party.schema.ts
 * Purpose: Rules for POST /lease-parties and PATCH /lease-parties/:id (tenants and owners of contracts).
 *          Qatar rules (phone, QID, ID type + number) from src/common/qatar.ts — for the party AND, for a COMPANY, its
 *          contact person (who becomes the Master Tenant on a tenant lease, so a COMPANY needs one: name, phone, ID).
 */
import { z } from "zod";
import { checkPhone, checkQatarRules, idTypeField } from "../../common/qatar.js";
import { note } from "../leasing.schema.js";

export const PARTY_TYPES = ["INDIVIDUAL", "COMPANY"] as const;

const text = (max: number) => z.string().trim().max(max).nullish();

export const partySchema = z
    .object({
        type: z.enum(PARTY_TYPES),
        name: z.string().trim().min(2, "Enter the name").max(150),
        nameAr: text(150),
        idType: idTypeField, // INDIVIDUAL
        idNumber: text(30),
        crNumber: text(30), // COMPANY
        phone: z.string().trim().min(7).max(30),
        email: z.email("Enter a valid email address").nullish(),
        city: text(60),
        zone: text(10),
        street: text(10),
        buildingNo: text(10),
        contactName: text(100),
        contactPhone: text(30),
        contactEmail: z.email("Enter a valid email address").nullish(),
        contactIdType: idTypeField,
        contactIdNumber: text(30),
        isAgent: z.boolean().optional(), // agent / broker: can be named on enquiries, offers and contracts (Step 40)
        notes: note.nullish(),
        status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
    })
    .superRefine((d, ctx) => {
        // The party's own phone / ID
        checkQatarRules(d, ctx);
        if (d.crNumber && !/^\d+(\/\d+)?$/.test(d.crNumber)) ctx.addIssue({ code: "custom", path: ["crNumber"], message: "CR number: digits (optionally /branch)" });

        if (d.type === "COMPANY") {
            // The contact person: required (becomes the Master Tenant), same Qatar rules
            if (!d.contactName || d.contactName.length < 2) ctx.addIssue({ code: "custom", path: ["contactName"], message: "Enter the contact person's name" });
            if (!d.contactPhone) ctx.addIssue({ code: "custom", path: ["contactPhone"], message: "Enter the contact person's phone" });
            checkPhone(d.contactPhone, ctx, "contactPhone");
            if (!d.contactIdType || !d.contactIdNumber) ctx.addIssue({ code: "custom", path: ["contactIdNumber"], message: "Enter the contact person's ID type and number" });
            if (d.contactIdType === "QID" && d.contactIdNumber && !/^\d{11}$/.test(d.contactIdNumber)) {
                ctx.addIssue({ code: "custom", path: ["contactIdNumber"], message: "QID must be 11 digits" });
            }
        } else if (d.contactName || d.contactPhone || d.contactIdNumber) {
            ctx.addIssue({ code: "custom", path: ["contactName"], message: "A contact person is only for companies" });
        }
    });

// GET /lease-parties?search=&role=owner|tenant|agent&status=
export const partyFilterSchema = z.object({
    search: z.string().trim().max(100).optional(),
    role: z.enum(["owner", "tenant", "agent"]).optional(), // named as owner / tenant on a contract, or marked as agent
    status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

export type PartyDto = z.infer<typeof partySchema>;
export type PartyFilterDto = z.infer<typeof partyFilterSchema>;
