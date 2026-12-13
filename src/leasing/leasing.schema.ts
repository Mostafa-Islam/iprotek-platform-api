/**
 * File: src/leasing/leasing.schema.ts
 * Purpose: Small zod pieces shared by the Leasing schemas (Step 38): money in QAR (Decimal(12,2)), plain dates,
 *          notes, a reason (≥ 10 characters for decisions that need one), and "A,B" status lists in query strings.
 */
import { z } from "zod";

// QAR with 2 decimals (Decimal(12,2) in the database)
export const money = z.number("Enter an amount").min(0, "0 or more").max(9_999_999_999.99, "Too large").multipleOf(0.01, "At most 2 decimals");

// "2026-03-01" (company time zone, no time)
export const plainDate = z.iso.date("Use the format YYYY-MM-DD");

export const note = z.string().trim().max(2000);

// Rejections, termination, cancelling a signed contract… (the audit row keeps it)
export const REASON_MIN = 10;
export const reason = z.string().trim().min(REASON_MIN, `Give a reason (at least ${REASON_MIN} characters)`).max(1000);
export const reasonSchema = z.object({ reason });
export type ReasonDto = z.infer<typeof reasonSchema>;

// "?status=A,B" → ["A", "B"]; unknown values → 400 with their names
export function statusList<const T extends readonly string[]>(values: T) {
    return z
        .string()
        .optional()
        .transform((value, ctx) => {
            if (!value) return undefined;
            const list = value.split(",").map((s) => s.trim());
            const unknown = list.filter((s) => !(values as readonly string[]).includes(s));
            if (unknown.length) ctx.addIssue({ code: "custom", message: `Unknown status: ${unknown.join(", ")}` });
            return list as T[number][];
        });
}
