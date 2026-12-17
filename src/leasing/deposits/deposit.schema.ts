/**
 * File: src/leasing/deposits/deposit.schema.ts
 * Purpose: Rules for the deposit routes (Step 39): receive (booking deposit on an offer, security deposit on a lease), refund /
 *          forfeit a booking deposit, ask for a settlement (deductions with reasons), approve / reject / pay it out, void a
 *          wrong receipt. Reasons ≥ 10 characters where money is given up or reversed.
 */
import { z } from "zod";
import { note, plainDate, reason } from "../leasing.schema.js";
import { positiveMoney, reference } from "../rent/rent.schema.js";
import { DEDUCTION_KINDS } from "./deposit-rules.js";

// A deposit may come as a cheque (not in the rent cheque register — the reference keeps its number)
export const DEPOSIT_METHODS = ["CASH", "BANK_TRANSFER", "CHEQUE", "CARD"] as const;
const method = z.enum(DEPOSIT_METHODS, "Select the method");

export const receiveDepositSchema = z.object({ receivedOn: plainDate, amount: positiveMoney, method, reference });

export const refundBookingSchema = z.object({ refundedOn: plainDate, method, reference, reason });

const noClaimTwice = (list: { claimId?: string | null }[]) => {
    const ids = list.flatMap((d) => (d.claimId ? [d.claimId] : []));
    return new Set(ids).size === ids.length;
};

export const settlementSchema = z.object({
    deductions: z
        .array(
            z.object({
                kind: z.enum(DEDUCTION_KINDS),
                amount: positiveMoney,
                reason: z.string().trim().min(3, "Say what it is for").max(300),
                workOrderCode: z.string().trim().max(30).nullish(), // typed text, not checked (another module)
                claimId: z.uuid().nullish(), // a proposed deduction (Step 43, deposit-claims.service.ts)
            }),
        )
        .max(30)
        .refine((list) => noClaimTwice(list), "A proposed deduction is there twice")
        .default([]),
    notes: note.nullish(),
});

export const approveSettlementSchema = z.object({ note: z.string().trim().max(1000).nullish() });

// method is needed only when there is something to pay out (the service checks)
export const payOutSchema = z.object({ refundedOn: plainDate, method: method.nullish(), reference });

export const DEPOSIT_VIEWS = ["held", "to-refund"] as const;
export const depositFilterSchema = z.object({
    view: z.enum(DEPOSIT_VIEWS).optional(),
    kind: z.enum(["BOOKING", "SECURITY"]).optional(),
    buildingId: z.uuid().optional(),
    search: z.string().trim().max(100).optional(),
});

export type ReceiveDepositDto = z.infer<typeof receiveDepositSchema>;
export type RefundBookingDto = z.infer<typeof refundBookingSchema>;
export type SettlementDto = z.infer<typeof settlementSchema>;
export type ApproveSettlementDto = z.infer<typeof approveSettlementSchema>;
export type PayOutDto = z.infer<typeof payOutSchema>;
export type DepositFilterDto = z.infer<typeof depositFilterSchema>;
