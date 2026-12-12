/**
 * File: src/history/history.schema.ts
 * Purpose: Query filters of the unit / building history routes (GET …/history, …/history/export).
 *          from / to: plain dates in the company time zone, both optional (defaults and the 5-year limit:
 *          resolvePeriod() in history-merge.ts, which needs the company's today).
 *          types: comma-separated event types (unknown → 400). status: comma-separated raw status values
 *          (OPEN, IN_PROGRESS, SUBMITTED…) — each source applies the ones it knows; events without a status are
 *          left out while a status filter is set.
 */
import { z } from "zod";
import { HISTORY_TYPES, type HistoryEventType } from "./history.types.js";

const plainDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD");

// "a,b" → ["a", "b"] (empty → undefined)
const csv = (value: string | undefined) => {
    const list = (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return list.length ? [...new Set(list)] : undefined;
};

export const historyFilterSchema = z
    .object({
        from: plainDate.optional(),
        to: plainDate.optional(),
        types: z
            .string()
            .optional()
            .transform((value, ctx): HistoryEventType[] | undefined => {
                const list = csv(value);
                const unknown = (list ?? []).filter((t) => !(HISTORY_TYPES as readonly string[]).includes(t));
                if (unknown.length) ctx.addIssue({ code: "custom", message: `Unknown event type: ${unknown.join(", ")}` });
                return list as HistoryEventType[] | undefined;
            }),
        status: z
            .string()
            .optional()
            .transform((value, ctx): string[] | undefined => {
                const list = csv(value);
                if (list?.some((s) => !/^[A-Z_]{2,30}$/.test(s))) ctx.addIssue({ code: "custom", message: "Unknown status" });
                return list;
            }),
    })
    .refine((f) => !f.from || !f.to || f.from <= f.to, { message: "The end date must be on or after the start date", path: ["to"] });

export type HistoryFilterDto = z.infer<typeof historyFilterSchema>;
