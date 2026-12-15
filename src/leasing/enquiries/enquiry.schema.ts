/**
 * File: src/leasing/enquiries/enquiry.schema.ts
 * Purpose: Rules for the enquiry routes (Step 38): create / edit an enquiry, viewings (plan + outcome), manual status
 *          moves (LOST needs a reason), and the list filters.
 */
import { z } from "zod";
import { checkPhone } from "../../common/qatar.js";
import { money, note, plainDate, statusList } from "../leasing.schema.js";

export const ENQUIRY_SOURCES = ["WALK_IN", "PHONE", "WEBSITE", "AGENT", "REFERRAL", "OTHER"] as const;
export const ENQUIRY_STATUSES = ["NEW", "VIEWING", "OFFERED", "WON", "LOST"] as const;
export const VIEWING_OUTCOMES = ["INTERESTED", "NOT_INTERESTED", "THINKING", "NO_SHOW"] as const;

export const enquirySchema = z
    .object({
        buildingId: z.uuid("Select a building"),
        unitIds: z.array(z.uuid()).max(20, "At most 20 units").default([]), // units of that building the prospect likes
        partyId: z.uuid().nullish(), // an existing party (else the prospect's name / phone)
        prospectName: z.string().trim().min(2, "Enter the prospect's name").max(150),
        prospectPhone: z.string().trim().min(7).max(30),
        prospectEmail: z.email("Enter a valid email address").nullish(),
        budgetMonthly: money.nullish(),
        wantedFrom: plainDate.nullish(),
        unitType: z.string().trim().max(40).nullish(),
        source: z.enum(ENQUIRY_SOURCES),
        agentName: z.string().trim().max(100).nullish(), // typed…
        agentPartyId: z.uuid().nullish(), // …or a party marked as agent (Step 40)
        assignedToId: z.uuid().nullish(), // the leasing officer (a user of the company)
        notes: note.nullish(),
    })
    .superRefine((d, ctx) => {
        checkPhone(d.prospectPhone, ctx, "prospectPhone");
        if (d.source === "AGENT" && !d.agentName && !d.agentPartyId) ctx.addIssue({ code: "custom", path: ["agentName"], message: "Choose the agent or enter their name" });
    });

// POST /lease-enquiries/:id/viewings and PATCH …/viewings/:viewingId — date + time in the company time zone
// (the API turns them into an instant, like the facility bookings)
export const viewingSchema = z.object({
    unitId: z.uuid("Select a unit"),
    date: plainDate,
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use the time format HH:MM"),
    outcome: z.enum(VIEWING_OUTCOMES).nullish(), // null = planned
    notes: note.nullish(),
});

// POST /lease-enquiries/:id/status — manual moves (VIEWING, LOST); OFFERED / WON follow the offers and contracts
export const enquiryStatusSchema = z
    .object({ status: z.enum(["VIEWING", "LOST"]), reason: z.string().trim().max(1000).nullish() })
    .refine((d) => d.status !== "LOST" || (d.reason && d.reason.length >= 5), { path: ["reason"], message: "Why was it lost? (at least 5 characters)" });

// GET /lease-enquiries?status=A,B&buildingId=&source=&assignedToId=&search=
export const enquiryFilterSchema = z.object({
    status: statusList(ENQUIRY_STATUSES),
    buildingId: z.uuid().optional(),
    source: z.enum(ENQUIRY_SOURCES).optional(),
    assignedToId: z.uuid().optional(),
    search: z.string().trim().max(100).optional(),
});

export type EnquiryDto = z.infer<typeof enquirySchema>;
export type ViewingDto = z.infer<typeof viewingSchema>;
export type EnquiryStatusDto = z.infer<typeof enquiryStatusSchema>;
export type EnquiryFilterDto = z.infer<typeof enquiryFilterSchema>;
