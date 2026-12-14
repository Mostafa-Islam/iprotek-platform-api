/**
 * File: src/leasing/rent/allocation.ts
 * Purpose: THE rule of which installments a payment pays (Step 39), pure and unit-tested (allocation.spec.ts):
 *          - allocateOldestFirst: by due date; "first" = the installment a cheque is linked to goes before the others;
 *            what doesn't fit is left over (a cleared cheque → tenant credit; a typed payment → 400 in the service)
 *          - splitProblem: a split typed by the office must add up to the payment and never pay an installment twice or
 *            more than its balance
 */
import { fromCents, qar, sumCents, toCents } from "./money.js";

export type OpenInstallment = { id: string; number: number; dueDate: string; balance: number };
export type AllocationLine = { installmentId: string; amount: number };

export function allocateOldestFirst(amount: number, open: OpenInstallment[], firstId?: string | null): { lines: AllocationLine[]; left: number } {
    const order = [...open].sort((a, b) => (a.id === firstId ? -1 : b.id === firstId ? 1 : a.dueDate.localeCompare(b.dueDate) || a.number - b.number));
    let left = toCents(amount);
    const lines: AllocationLine[] = [];
    for (const i of order) {
        if (left <= 0) break;
        const part = Math.min(left, toCents(i.balance));
        if (part <= 0) continue;
        lines.push({ installmentId: i.id, amount: fromCents(part) });
        left -= part;
    }
    return { lines, left: fromCents(left) };
}

// null = fine; otherwise the message for the user (400). exact = the split must use the whole amount
export function splitProblem(amount: number, lines: AllocationLine[], open: OpenInstallment[], exact = true): string | null {
    const seen = new Set<string>();
    for (const l of lines) {
        const i = open.find((o) => o.id === l.installmentId);
        if (!i) return "One of the installments is not open any more — reload and try again";
        if (seen.has(i.id)) return `Installment ${i.number} is in the split twice`;
        seen.add(i.id);
        if (toCents(l.amount) <= 0) return `Enter an amount for installment ${i.number}`;
        if (toCents(l.amount) > toCents(i.balance)) return `Installment ${i.number} only needs ${qar(i.balance)}`;
    }
    const total = sumCents(lines.map((l) => l.amount));
    if (exact && total !== toCents(amount)) return `The split adds up to ${qar(fromCents(total))}, not ${qar(amount)}`;
    if (total > toCents(amount)) return `The split is more than ${qar(amount)}`;
    return null;
}
