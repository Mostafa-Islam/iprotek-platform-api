/**
 * File: src/maintenance/ppm/ppm.schema.ts
 * Purpose: Rules for the PPM plan bodies and filters:
 *          POST / PATCH /ppm, GET /ppm?…, POST /ppm/run.
 *          Rules that need the database (category types, assets in the building, active staff, lead days
 *          shorter than the period) are checked in PpmService.
 */
import { z } from "zod";
import { STAFF_SKILLS } from "../../staff/staff.schema.js";
import { WORK_ORDER_PRIORITIES } from "../work-orders/work-order.schema.js";
import { INTERVAL_MAX } from "./ppm-schedule.js";

// Same values as the enums in schema.prisma
export const PPM_FREQUENCY_UNITS = ["DAY", "WEEK", "MONTH", "YEAR"] as const;
export const PPM_PLAN_STATUSES = ["ACTIVE", "PAUSED"] as const;
export const PPM_ASSIGNMENT_MODES = ["STAFF", "SKILL"] as const;
export const PPM_WORK_ORDER_MODES = ["PER_ASSET", "SINGLE"] as const;

const UNIT_LABEL = { DAY: "days", WEEK: "weeks", MONTH: "months", YEAR: "years" } as const;

// "2026-03-01" (no time)
const date = z.iso.date("Use the format YYYY-MM-DD");

export const ppmPlanSchema = z
    .object({
        title: z.string().trim().min(3).max(150),
        description: z.string().trim().max(4000).nullish(),
        categoryId: z.uuid("Select a PM category"), // Category of type PM
        workOrderCategoryId: z.uuid().nullish(), // Category of type WORK_ORDER (copied to work orders)
        priority: z.enum(WORK_ORDER_PRIORITIES).nullish(),
        // Where: building required; level / unit optional; assets in the same building
        buildingId: z.uuid("Select a building"),
        levelId: z.uuid().nullish(),
        unitId: z.uuid().nullish(),
        assetIds: z.array(z.uuid()).max(200),
        workOrderMode: z.enum(PPM_WORK_ORDER_MODES),
        // Who: named staff, or a skill (least-busy staff with it, picked by the generator)
        assignmentMode: z.enum(PPM_ASSIGNMENT_MODES),
        assigneeIds: z.array(z.uuid()).max(20),
        skill: z.enum(STAFF_SKILLS).nullish(),
        estimatedMinutes: z.int().min(5).max(10_080).nullish(), // up to a week
        // Checklist copied into every work order
        tasks: z.array(z.string().trim().min(1, "A checklist item can't be empty").max(200)).max(50, "At most 50 checklist items"),
        // Schedule
        frequencyUnit: z.enum(PPM_FREQUENCY_UNITS),
        interval: z.int().min(1),
        startDate: date,
        endDate: date.nullish(),
        leadDays: z.int().min(0).max(90),
        // Step 35: every work order gets a visit to book with the unit's resident (unit plans only — checked in PpmService)
        needsAppointment: z.boolean().default(false),
    })
    .superRefine((v, ctx) => {
        // "Every N" range per unit (e.g. at most every 24 months)
        if (v.interval > INTERVAL_MAX[v.frequencyUnit]) {
            ctx.addIssue({ code: "custom", path: ["interval"], message: `Repeat every 1 to ${INTERVAL_MAX[v.frequencyUnit]} ${UNIT_LABEL[v.frequencyUnit]}` });
        }
        if (v.endDate && v.endDate < v.startDate) ctx.addIssue({ code: "custom", path: ["endDate"], message: "The end date must be on or after the start date" });
        if (v.assignmentMode === "STAFF" && v.assigneeIds.length === 0) {
            ctx.addIssue({ code: "custom", path: ["assigneeIds"], message: "Select at least one assignee, or assign by skill" });
        }
        if (v.assignmentMode === "SKILL" && !v.skill) ctx.addIssue({ code: "custom", path: ["skill"], message: "Select a skill" });
    });

// GET /ppm?status=ACTIVE&buildingId=…&categoryId=…&frequencyUnit=MONTH&assetId=…&search=…
export const ppmFilterSchema = z.object({
    status: z.enum(PPM_PLAN_STATUSES).optional(),
    buildingId: z.uuid().optional(),
    categoryId: z.uuid().optional(),
    frequencyUnit: z.enum(PPM_FREQUENCY_UNITS).optional(),
    assetId: z.uuid().optional(),
    due: z.enum(["week"]).optional(), // next due date within 7 days (the plan's dueThisWeek)
    search: z.string().trim().max(100).optional(),
});

// POST /ppm/run — asOf ("as if today were") only when PPM_ALLOW_ASOF=true (checked in the service);
// planId = only this plan (testing one plan without moving the others on)
export const ppmRunSchema = z.object({ asOf: date.optional(), planId: z.uuid().optional() });

// TypeScript types made from the schemas
export type PpmPlanDto = z.infer<typeof ppmPlanSchema>;
export type PpmFilterDto = z.infer<typeof ppmFilterSchema>;
export type PpmRunDto = z.infer<typeof ppmRunSchema>;
