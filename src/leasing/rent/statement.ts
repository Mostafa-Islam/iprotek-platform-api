/**
 * File: src/leasing/rent/statement.ts
 * Purpose: The tenant statement of one lease (Step 39), pure and unit-tested (statement.spec.ts): what was charged and what
 *          was received, in date order with a running balance (positive = the tenant owes, negative = paid ahead / credit).
 *          - charges: installments due up to today (not cancelled, not "settled before the system"), a waiver is a credit line
 *          - credits: every payment that isn't voided (rent taken from the deposit too)
 */
import { fromCents, toCents } from "./money.js";

export type StatementLine = { date: string; text: string; charge: number | null; credit: number | null; balance: number };

type Installment = { number: number; periodStart: string; periodEnd: string; dueDate: string; amount: number; waivedAmount: number; status: string; settledBefore: boolean };
type Payment = { receivedOn: string; amount: number; status: string; text: string };

export function statementLines(installments: Installment[], payments: Payment[], today: string): { lines: StatementLine[]; balance: number } {
    const moves: { date: string; order: number; text: string; cents: number }[] = [];
    for (const i of installments) {
        if (i.status === "CANCELLED" || i.settledBefore || i.dueDate > today) continue;
        moves.push({ date: i.dueDate, order: 0, text: `Rent ${i.periodStart} → ${i.periodEnd} (installment ${i.number})`, cents: toCents(i.amount) });
        if (toCents(i.waivedAmount) > 0) moves.push({ date: i.dueDate, order: 1, text: `Waived (installment ${i.number})`, cents: -toCents(i.waivedAmount) });
    }
    for (const p of payments) if (p.status !== "VOIDED") moves.push({ date: p.receivedOn, order: 2, text: p.text, cents: -toCents(p.amount) });
    moves.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);

    let balance = 0;
    const lines = moves.map((m) => {
        balance += m.cents;
        return { date: m.date, text: m.text, charge: m.cents >= 0 ? fromCents(m.cents) : null, credit: m.cents < 0 ? fromCents(-m.cents) : null, balance: fromCents(balance) };
    });
    return { lines, balance: fromCents(balance) };
}
