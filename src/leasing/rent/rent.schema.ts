/**
 * File: src/leasing/rent/rent.schema.ts
 * Purpose: Rules for the rent routes (Step 39): generate a schedule ("settled before the system up to"), record a payment
 *          (with an optional split), apply tenant credit, list filters. The methods typed by the office are CASH /
 *          BANK_TRANSFER / CARD — CHEQUE comes from a cleared cheque, DEPOSIT from a deposit settlement.
 */
import { z } from "zod";
import { money, note, plainDate } from "../leasing.schema.js";
import { AGING_BUCKETS } from "./arrears-rules.js";

// "More than QAR 0" (a payment, a cheque, a deposit)
export const positiveMoney = money.refine((n) => n > 0, "More than 0");
export const reference = z.string().trim().max(100).nullish();

export const OFFICE_METHODS = ["CASH", "BANK_TRANSFER", "CARD"] as const;
export const RENT_VIEWS = ["month", "overdue", "upcoming"] as const;

// Onboarding: installments due on or before this day were settled before the system → WAIVED (not billed, not late)
export const generateScheduleSchema = z.object({ settledUpTo: plainDate.nullish() });

const split = z.array(z.object({ installmentId: z.uuid(), amount: positiveMoney })).max(120);

export const paymentSchema = z.object({
    receivedOn: plainDate,
    amount: positiveMoney,
    method: z.enum(OFFICE_METHODS, "Select how it was paid"),
    reference,
    notes: note.nullish(),
    allocations: split.nullish(), // none = oldest installment first
});

export const applyCreditSchema = z.object({ allocations: split.nullish() });

// GET /rent?view=month|overdue|upcoming&aging=0-30|31-60|61-90|90%2B&buildingId=&contractId=&search=
export const rentFilterSchema = z.object({
    view: z.enum(RENT_VIEWS).optional(),
    aging: z.enum(AGING_BUCKETS).optional(), // with view=overdue
    buildingId: z.uuid().optional(),
    contractId: z.uuid().optional(),
    search: z.string().trim().max(100).optional(),
});

export type GenerateScheduleDto = z.infer<typeof generateScheduleSchema>;
export type PaymentDto = z.infer<typeof paymentSchema>;
export type ApplyCreditDto = z.infer<typeof applyCreditSchema>;
export type RentFilterDto = z.infer<typeof rentFilterSchema>;
