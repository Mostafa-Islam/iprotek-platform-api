/**
 * File: src/services/catalogue/service.schema.ts
 * Purpose: Rules for the service catalogue (Step 43): POST /services, PATCH /services/:id (same body), GET /services?…, and the
 *          availability query. Hours per weekday follow the shared slot rules (common/slots/slot-rules.ts).
 */
import { z } from "zod";
import { dayHoursProblem, STEP_MINUTES } from "../../common/slots/slot-rules.js";

// Same values as the enums in schema.prisma
export const SERVICE_CATEGORIES = ["CLEANING", "CAR_WASH", "OTHER"] as const;
export const RESIDENT_TYPES = ["owner", "member", "master_tenant", "tenant_member"] as const;

export const SERVICE_CATEGORY_LABEL: Record<(typeof SERVICE_CATEGORIES)[number], string> = { CLEANING: "Cleaning", CAR_WASH: "Car wash", OTHER: "Other" };

const dayHours = z
    .object({ open: z.string().trim(), close: z.string().trim() })
    .nullable()
    .superRefine((day, ctx) => {
        const problem = dayHoursProblem(day);
        if (problem) ctx.addIssue({ code: "custom", message: problem });
    });

export const serviceSchema = z
    .object({
        name: z.string().trim().min(2, "Name is required").max(100),
        nameAr: z.string().trim().max(100).nullish(),
        category: z.enum(SERVICE_CATEGORIES, "Select a category"),
        description: z.string().trim().max(2000).nullish(),
        price: z.number("Enter an amount").positive("More than 0 — or leave it empty for a free service").max(1_000_000).multipleOf(0.01, "At most 2 decimals").nullish(),
        durationMinutes: z.int().min(STEP_MINUTES).max(12 * 60).refine((m) => m % STEP_MINUTES === 0, `Use steps of ${STEP_MINUTES} minutes`),
        openingHours: z.array(dayHours).length(7, "Give the hours of all 7 weekdays"), // 0 = Sunday
        capacity: z.int().min(1, "At least 1").max(100),
        minNoticeHours: z.int().min(0).max(168),
        maxAdvanceDays: z.int().min(1).max(365),
        cancelCutoffHours: z.int().min(0).max(168),
        allowedTypes: z.array(z.enum(RESIDENT_TYPES)).min(1, "Choose who may order"),
        requiresApproval: z.boolean(),
        buildingIds: z.array(z.uuid()).max(500).default([]), // none = every building
        status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
    })
    .superRefine((v, ctx) => {
        if (!v.openingHours.some(Boolean)) ctx.addIssue({ code: "custom", path: ["openingHours"], message: "Open the service on at least one day" });
        const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
        if (v.openingHours.some((d) => d && minutes(d.close) - minutes(d.open) < v.durationMinutes)) ctx.addIssue({ code: "custom", path: ["openingHours"], message: "Every open day must be long enough for one visit" });
    });

export const serviceFilterSchema = z.object({
    search: z.string().trim().max(100).optional(),
    category: z.enum(SERVICE_CATEGORIES).optional(),
    status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

// ?from=YYYY-MM-DD&days=1..7 (default: company today, 1 day)
export const slotsSchema = z.object({ from: z.iso.date("Use the format YYYY-MM-DD").optional(), days: z.coerce.number().int().min(1).max(7).default(1) });

export type ServiceDto = z.infer<typeof serviceSchema>;
export type ServiceFilterDto = z.infer<typeof serviceFilterSchema>;
export type SlotsDto = z.infer<typeof slotsSchema>;
