/**
 * File: src/leasing/owner-billing/owner-statement-math.ts
 * Purpose: THE figures of owner invoices and statements (Step 40, #15), pure and unit-tested (owner-billing.spec.ts), in whole
 *          dirhams:
 *          - rentCorrection: late changes of periods already invoiced (a cheque bounced, a payment voided or back-dated after
 *            the invoice was issued). Issued invoices stay frozen; this invoice takes the difference over. Σ what was really
 *            collected in those periods − Σ what their invoices counted. Never takes the collected rent below 0: the rest
 *            stays open and comes back on the next invoice by itself.
 *          - managementFee: PERCENT of the rent collected, or FIXED (pro-rated by days in a clipped first / last period)
 *          - feeLines: the automatic fee lines (the fee of the period, and the fee on the correction)
 *          - ownerStatement: collected ± correction − the invoice = net to the owner; what the owner already paid on the
 *            invoice is NOT taken off again
 *          - remittanceSplit: what a remittance settles on the invoice and what is paid out
 */
import { fromCents, sumCents, toCents } from "../rent/money.js";

type Amount = number | { toString(): string };

// ---------- Corrections ----------

// others = the agreement's other issued invoices: what their period collected NOW, and what they counted
export function rentCorrection(collected: Amount, others: { collectedNow: Amount; rentCollected: Amount; rentCorrection: Amount }[]): number {
    const open = others.reduce((sum, o) => sum + toCents(o.collectedNow) - toCents(o.rentCollected) - toCents(o.rentCorrection), 0);
    return fromCents(Math.max(open, -toCents(collected)));
}

// ---------- Fee ----------

export type Fee = { type: "PERCENT" | "FIXED"; value: Amount; share: { days: number; of: number } };

export function managementFee(fee: Fee, collected: Amount): number {
    // The value has 2 decimals → whole hundredths
    const hundredths = toCents(fee.value);
    if (fee.type === "PERCENT") return fromCents(Math.round((toCents(collected) * hundredths) / 10_000));
    return fromCents(Math.round((hundredths * fee.share.days) / fee.share.of));
}

export type FeeLine = { kind: "MANAGEMENT_FEE" | "FEE_CORRECTION"; description: string; amount: number };

export function feeLines(fee: Fee, collected: Amount, correction: Amount): FeeLine[] {
    const base = managementFee(fee, collected);
    const partial = fee.type === "FIXED" && fee.share.days < fee.share.of ? ` (${fee.share.days} of ${fee.share.of} days)` : "";
    const lines: FeeLine[] = [{ kind: "MANAGEMENT_FEE", description: fee.type === "PERCENT" ? `Management fee — ${Number(fee.value.toString())}% of the rent collected` : `Management fee — fixed${partial}`, amount: base }];
    // The fee on collected ± correction, less the fee above: so rounding never makes the two lines go below 0
    const corrected = fee.type === "PERCENT" ? toCents(managementFee(fee, fromCents(toCents(collected) + toCents(correction)))) - toCents(base) : 0;
    if (corrected !== 0) lines.push({ kind: "FEE_CORRECTION", description: "Management fee — correction of earlier periods", amount: fromCents(corrected) });
    return lines;
}

// ---------- Statement ----------

export type StatementInput = {
    rentCollected: Amount;
    rentCorrection: Amount;
    lines: { kind: string; amount: Amount }[];
    payments: { method: string; amount: Amount }[]; // of the invoice, reversals included (negative)
};

export type OwnerStatement = {
    rentCollected: number;
    rentCorrection: number;
    collected: number; // both
    fee: number;
    extraWorks: number;
    commissions: number;
    invoiceTotal: number;
    paidByOwner: number; // paid to us directly — not deducted again
    toDeduct: number; // invoiceTotal − paidByOwner
    net: number; // to pay to the owner (never below 0)
    ownerOwes: number; // what the rent doesn't cover
};

export function ownerStatement(s: StatementInput): OwnerStatement {
    const of = (...kinds: string[]) => sumCents(s.lines.filter((l) => kinds.includes(l.kind)).map((l) => l.amount));
    const collected = toCents(s.rentCollected) + toCents(s.rentCorrection);
    const total = sumCents(s.lines.map((l) => l.amount));
    const paidByOwner = sumCents(s.payments.filter((p) => p.method !== "DEDUCTION").map((p) => p.amount));
    const toDeduct = total - paidByOwner;
    const net = collected - toDeduct;
    return {
        rentCollected: fromCents(toCents(s.rentCollected)),
        rentCorrection: fromCents(toCents(s.rentCorrection)),
        collected: fromCents(collected),
        fee: fromCents(of("MANAGEMENT_FEE", "FEE_CORRECTION")),
        extraWorks: fromCents(of("EXTRA_WORK")),
        commissions: fromCents(of("COMMISSION")),
        invoiceTotal: fromCents(total),
        paidByOwner: fromCents(paidByOwner),
        toDeduct: fromCents(toDeduct),
        net: fromCents(Math.max(0, net)),
        ownerOwes: fromCents(Math.max(0, -net)),
    };
}

// ---------- Remittance ----------

// collected = what belongs to the owner; balance = still open on the invoice. deduct false = the owner pays the invoice apart.
export function remittanceSplit(collected: Amount, balance: Amount, deduct: boolean): { deducted: number; amount: number } {
    const have = toCents(collected);
    const deducted = deduct ? Math.min(have, toCents(balance)) : 0;
    return { deducted: fromCents(deducted), amount: fromCents(have - deducted) };
}
