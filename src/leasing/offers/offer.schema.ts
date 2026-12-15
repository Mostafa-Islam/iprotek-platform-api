/**
 * File: src/leasing/offers/offer.schema.ts
 * Purpose: Rules for the offer routes (Step 38): create / edit a draft (terms for ONE unit), approve (optional note),
 *          reject / withdraw (reason ≥ 10), and the list filters. The end date is computed (start + term − 1 day).
 */
import { z } from "zod";
import { money, note, plainDate, statusList } from "../leasing.schema.js";

export const PAYMENT_FREQUENCIES = ["MONTHLY", "QUARTERLY", "HALF_YEARLY", "YEARLY"] as const;
export const OFFER_STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED", "ACCEPTED", "CONTRACTED", "WITHDRAWN", "EXPIRED"] as const;

// Quick views: to-approve = waiting for approval · open = not final · expired = still open past "valid until"
export const OFFER_VIEWS = ["to-approve", "open", "expired"] as const;

export const offerSchema = z.object({
    enquiryId: z.uuid("Select the enquiry"),
    unitId: z.uuid("Select a unit"),
    monthlyRent: money.min(1, "Enter the monthly rent"),
    paymentFrequency: z.enum(PAYMENT_FREQUENCIES),
    chequeCount: z.int("Whole number").min(1, "At least 1 cheque").max(60, "At most 60 cheques"),
    depositAmount: money.nullish(),
    freeMonths: z.int("Whole months").min(0, "0 or more").max(12, "At most 12 months"),
    startDate: plainDate,
    termMonths: z.int("Whole months").min(1, "At least 1 month").max(120, "At most 120 months"),
    terms: note.nullish(),
    agentPartyId: z.uuid().nullish(), // agent / broker (Step 40): copied to the contract
    validUntil: plainDate.nullish(), // default: today + the "offer valid" days setting
});

export const approveOfferSchema = z.object({ note: z.string().trim().max(1000).nullish() });

// GET /lease-offers?view=&status=&buildingId=&unitId=&enquiryId=&search=
export const offerFilterSchema = z.object({
    view: z.enum(OFFER_VIEWS).optional(),
    status: statusList(OFFER_STATUSES),
    buildingId: z.uuid().optional(),
    unitId: z.uuid().optional(),
    enquiryId: z.uuid().optional(),
    search: z.string().trim().max(100).optional(),
});

export type OfferDto = z.infer<typeof offerSchema>;
export type ApproveOfferDto = z.infer<typeof approveOfferSchema>;
export type OfferFilterDto = z.infer<typeof offerFilterSchema>;
