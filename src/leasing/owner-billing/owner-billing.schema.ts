/**
 * File: src/leasing/owner-billing/owner-billing.schema.ts
 * Purpose: Rules for the owner invoice, statement and remittance routes (Step 40). Reasons (void, cancel) = the shared reasonSchema.
 */
import { z } from "zod";
import { note, plainDate, statusList } from "../leasing.schema.js";
import { positiveMoney, reference } from "../rent/rent.schema.js";
import { OWNER_INVOICE_STATUSES } from "./owner-invoice-status.js";

// What the office may choose (DEDUCTION is made only by a remittance)
export const OWNER_PAYMENT_METHODS = ["CASH", "BANK_TRANSFER", "CHEQUE", "CARD"] as const;

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use the format YYYY-MM");

// POST /owner-invoices/generate: every agreement with a period ending in that month (or only the chosen ones)
export const generateInvoicesSchema = z.object({ month, agreementIds: z.array(z.uuid()).min(1, "Choose at least one agreement").max(500).optional() });

// PATCH /owner-invoices/:id (DRAFT): the whole list of extra works, and the notes
export const updateInvoiceSchema = z.object({
    extraWorks: z.array(z.object({ description: z.string().trim().min(3, "Describe the work").max(300), amount: positiveMoney, reference })).max(100, "At most 100 lines"),
    notes: note.nullish(),
});

export const ownerPaymentSchema = z.object({
    paidOn: plainDate,
    amount: positiveMoney,
    method: z.enum(OWNER_PAYMENT_METHODS, "Select how it was paid"),
    reference,
    notes: z.string().trim().max(500).nullish(),
});

// POST /owner-statements/:invoiceId/remittance
export const remittanceSchema = z.object({
    paidOn: plainDate,
    deductInvoice: z.boolean(), // true = settle the invoice from the rent; false = the owner pays it apart
    method: z.enum(OWNER_PAYMENT_METHODS).nullish(), // needed when money is paid out (service)
    reference,
    notes: z.string().trim().max(500).nullish(),
});

// GET /owner-invoices?view=to-issue|unpaid&status=&partyId=&agreementId=&buildingId=&month=&search=
export const ownerInvoiceFilterSchema = z.object({
    view: z.enum(["to-issue", "unpaid"]).optional(), // drafts · issued and still to pay
    status: statusList(OWNER_INVOICE_STATUSES),
    partyId: z.uuid().optional(), // the owner
    agreementId: z.uuid().optional(),
    buildingId: z.uuid().optional(),
    month: month.optional(), // periods ending in that month
    search: z.string().trim().max(100).optional(),
});

export type GenerateInvoicesDto = z.infer<typeof generateInvoicesSchema>;
export type UpdateInvoiceDto = z.infer<typeof updateInvoiceSchema>;
export type OwnerPaymentDto = z.infer<typeof ownerPaymentSchema>;
export type RemittanceDto = z.infer<typeof remittanceSchema>;
export type OwnerInvoiceFilterDto = z.infer<typeof ownerInvoiceFilterSchema>;
