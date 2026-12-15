/**
 * File: src/leasing/owner-billing/owner-invoice-status.ts
 * Purpose: THE flow of an owner invoice (Step 40, #15), pure and unit-tested:
 *          DRAFT → ISSUED (frozen) → PART_PAID / PAID; DRAFT → CANCELLED; ISSUED → VOID (reason) — only while nothing is paid.
 *          ⚠ Copied in the front end features/leasing/owner-billing/invoice-status.ts (buttons) — change both.
 *          PART_PAID / PAID are never typed: paidStatus() says them from the amounts (a voided payment goes back).
 */
import { toCents } from "../rent/money.js";

export const OWNER_INVOICE_STATUSES = ["DRAFT", "ISSUED", "PART_PAID", "PAID", "CANCELLED", "VOID"] as const;
export type OwnerInvoiceStatus = (typeof OWNER_INVOICE_STATUSES)[number];

export const OWNER_INVOICE_TRANSITIONS: Record<OwnerInvoiceStatus, readonly OwnerInvoiceStatus[]> = {
    DRAFT: ["ISSUED", "CANCELLED"],
    ISSUED: ["PART_PAID", "PAID", "VOID"],
    PART_PAID: ["ISSUED", "PAID"],
    PAID: ["ISSUED", "PART_PAID"],
    CANCELLED: [],
    VOID: [],
};

export const OWNER_INVOICE_STATUS_LABEL: Record<OwnerInvoiceStatus, string> = { DRAFT: "Draft", ISSUED: "Issued", PART_PAID: "Part paid", PAID: "Paid", CANCELLED: "Cancelled", VOID: "Void" };

// Frozen and real: counted in statements, corrections and reports
export const ISSUED_STATUSES: OwnerInvoiceStatus[] = ["ISSUED", "PART_PAID", "PAID"];
// The owner still owes something
export const UNPAID_STATUSES: OwnerInvoiceStatus[] = ["ISSUED", "PART_PAID"];

export const canMoveInvoice = (from: OwnerInvoiceStatus, to: OwnerInvoiceStatus) => OWNER_INVOICE_TRANSITIONS[from].includes(to);

export function invoiceMoveProblem(from: OwnerInvoiceStatus, to: OwnerInvoiceStatus): string | null {
    if (canMoveInvoice(from, to)) return null;
    if (OWNER_INVOICE_TRANSITIONS[from].length === 0) return `This invoice is already ${OWNER_INVOICE_STATUS_LABEL[from].toLowerCase()}`;
    if (to === "VOID" && from === "DRAFT") return "A draft is cancelled, not voided";
    if (to === "VOID") return "This invoice has payments — void them first";
    if (to === "CANCELLED") return "An issued invoice can't be cancelled — void it instead";
    return `An invoice that is "${OWNER_INVOICE_STATUS_LABEL[from]}" can't be set to "${OWNER_INVOICE_STATUS_LABEL[to]}"`;
}

type Amount = number | { toString(): string };

// The status the amounts say (issued invoices only); nothing to pay = paid
export function paidStatus(total: Amount, paid: Amount): OwnerInvoiceStatus {
    if (toCents(paid) >= toCents(total)) return "PAID";
    return toCents(paid) > 0 ? "PART_PAID" : "ISSUED";
}
