/**
 * File: src/leasing/cheques/cheque.schema.ts
 * Purpose: Rules for the post-dated cheque routes (Step 39): receive several at once, deposit, clear, bounce (reason +
 *          optional bank charge, recorded only), replace a bounced one, return to the tenant, cancel (recorded by mistake).
 */
import { z } from "zod";
import { money, note, plainDate, reason } from "../leasing.schema.js";
import { positiveMoney } from "../rent/rent.schema.js";

const chequeNumber = z.string().trim().min(1, "Enter the cheque number").max(30).regex(/^[A-Za-z0-9-]+$/, "Letters and digits only");
const bankName = z.string().trim().min(2, "Enter the bank").max(100);
const drawerName = z.string().trim().min(2, "Enter the name on the account").max(150);
const installmentNumber = z.int("Select the installment").min(1).max(200);

export const receiveChequesSchema = z.object({
    receivedOn: plainDate,
    bankName,
    drawerName,
    notes: note.nullish(),
    cheques: z
        .array(z.object({ chequeNumber, amount: positiveMoney, chequeDate: plainDate, installmentNumber }))
        .min(1, "Add at least one cheque")
        .max(60, "At most 60 cheques at once"),
});

export const depositChequeSchema = z.object({ depositedOn: plainDate });
export const clearChequeSchema = z.object({ clearedOn: plainDate });
export const bounceChequeSchema = z.object({
    bouncedOn: plainDate,
    reason: z.string().trim().min(3, "Enter the bank's reason").max(500),
    bankCharge: money.nullish(), // default: the "rent" setting
});
export const replaceChequeSchema = z.object({
    receivedOn: plainDate,
    chequeNumber,
    bankName,
    drawerName,
    amount: positiveMoney,
    chequeDate: plainDate,
});
export const returnChequeSchema = z.object({ returnedOn: plainDate, note: z.string().trim().max(500).nullish() });
export const cancelChequeSchema = z.object({ reason });

// Quick views: to-deposit = in hand, cheque date ≤ today + 7, its installment still to pay · to-return = in hand but not
// needed any more · bounced = the installment is still to pay
export const CHEQUE_VIEWS = ["to-deposit", "deposited", "bounced", "in-hand", "to-return"] as const;

export const chequeFilterSchema = z.object({
    view: z.enum(CHEQUE_VIEWS).optional(),
    buildingId: z.uuid().optional(),
    contractId: z.uuid().optional(),
    search: z.string().trim().max(100).optional(),
});

export type ReceiveChequesDto = z.infer<typeof receiveChequesSchema>;
export type DepositChequeDto = z.infer<typeof depositChequeSchema>;
export type ClearChequeDto = z.infer<typeof clearChequeSchema>;
export type BounceChequeDto = z.infer<typeof bounceChequeSchema>;
export type ReplaceChequeDto = z.infer<typeof replaceChequeSchema>;
export type ReturnChequeDto = z.infer<typeof returnChequeSchema>;
export type ChequeFilterDto = z.infer<typeof chequeFilterSchema>;
