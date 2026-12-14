/**
 * File: src/leasing/rent/money.ts
 * Purpose: Money maths of the rent module parts (Step 39) in WHOLE DIRHAMS (integers), so 0.1 + 0.2 never drifts. Amounts
 *          are Decimal(12,2) in the database and plain numbers (QAR) in the JSON; every sum / comparison goes through here.
 */

type Amount = number | { toString(): string };

// QAR 9000.50 → 900050
export const toCents = (v: Amount | null | undefined) => (v === null || v === undefined ? 0 : Math.round(Number(v.toString()) * 100));

// 900050 → 9000.5
export const fromCents = (cents: number) => cents / 100;

export const sumCents = (values: (Amount | null | undefined)[]) => values.reduce<number>((a, v) => a + toCents(v), 0);

// Sum in QAR
export const sumMoney = (values: (Amount | null | undefined)[]) => fromCents(sumCents(values));

// "QAR 9,000.50" (messages, timeline)
export const qar = (v: Amount) => `QAR ${fromCents(toCents(v)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
