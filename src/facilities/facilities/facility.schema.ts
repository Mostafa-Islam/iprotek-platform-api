/**
 * File: src/facilities/facilities/facility.schema.ts
 * Purpose: Rules for the facility bodies and list filters (Step 37, module "facilities"):
 *          POST /facilities, PATCH /facilities/:id (same body), GET /facilities?…
 *          The place (building / level / common area of the company) is checked by the service.
 */
import { z } from "zod";
import { dayHoursProblem, STEP_MINUTES } from "../bookings/booking-rules.js";

// Same values as the enums in schema.prisma
export const FACILITY_KINDS = ["GYM", "POOL", "BBQ", "HALL", "COURT", "MEETING_ROOM", "PLAYGROUND", "OTHER"] as const;
export const BOOKING_MODES = ["SLOTS", "FLEXIBLE"] as const;
export const RESIDENT_TYPES = ["owner", "member", "master_tenant", "tenant_member"] as const;

// Photos (shared upload rules, common/storage/uploads.ts)
export const MAX_FACILITY_PHOTOS = 10;
export const MAX_FACILITY_PHOTO_BYTES = 5 * 1024 * 1024;

// One weekday: open / close, or null = closed
const dayHours = z
    .object({ open: z.string().trim(), close: z.string().trim() })
    .nullable()
    .superRefine((day, ctx) => {
        const problem = dayHoursProblem(day);
        if (problem) ctx.addIssue({ code: "custom", message: problem });
    });

const minutes = (max: number) => z.number().int().min(STEP_MINUTES).max(max).refine((m) => m % STEP_MINUTES === 0, `Use steps of ${STEP_MINUTES} minutes`);
const money = z.number().min(0).max(1_000_000).multipleOf(0.01).nullish();
const optionalLimit = (max: number) => z.number().int().min(1).max(max).nullish();

// POST /facilities · PATCH /facilities/:id
export const facilitySchema = z
    .object({
        name: z.string().trim().min(2, "Name is required").max(100),
        nameAr: z.string().trim().max(100).nullish(),
        kind: z.enum(FACILITY_KINDS),
        buildingId: z.uuid("Choose a building"),
        levelId: z.uuid().nullish(),
        unitId: z.uuid().nullish(), // a common area (category AREA) on that level
        description: z.string().trim().max(2000).nullish(),
        rulesText: z.string().trim().max(4000).nullish(),
        capacity: z.number().int().min(1, "Capacity is at least 1").max(500),
        maxGuests: z.number().int().min(0).max(50).default(0),
        mode: z.enum(BOOKING_MODES),
        slotMinutes: minutes(8 * 60).nullish(),
        minMinutes: minutes(24 * 60).default(30),
        maxMinutes: minutes(24 * 60),
        openingHours: z.array(dayHours).length(7, "Give the hours of all 7 weekdays"), // 0 = Sunday
        minNoticeHours: z.number().int().min(0).max(168).default(0),
        maxAdvanceDays: z.number().int().min(1).max(365).default(30),
        cancelCutoffHours: z.number().int().min(0).max(168).default(24),
        maxPerDay: optionalLimit(10),
        maxPerWeek: optionalLimit(50),
        allowedTypes: z.array(z.enum(RESIDENT_TYPES)).min(1, "Choose who may book"),
        requiresApproval: z.boolean().default(false),
        fee: money,
        deposit: money,
        status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
    })
    .superRefine((v, ctx) => {
        if (v.unitId && !v.levelId) ctx.addIssue({ code: "custom", path: ["levelId"], message: "Choose the level of the common area" });
        if (v.mode === "SLOTS") {
            if (!v.slotMinutes) ctx.addIssue({ code: "custom", path: ["slotMinutes"], message: "Choose the slot length" });
            else if (v.maxMinutes % v.slotMinutes !== 0 || v.maxMinutes < v.slotMinutes) {
                ctx.addIssue({ code: "custom", path: ["maxMinutes"], message: "The longest booking must be a whole number of slots" });
            }
        } else if (v.maxMinutes < v.minMinutes) {
            ctx.addIssue({ code: "custom", path: ["maxMinutes"], message: "The longest booking can't be shorter than the shortest" });
        }
        if (v.maxPerDay && v.maxPerWeek && v.maxPerWeek < v.maxPerDay) {
            ctx.addIssue({ code: "custom", path: ["maxPerWeek"], message: "The weekly limit can't be lower than the daily limit" });
        }
        if (!v.openingHours.some(Boolean)) ctx.addIssue({ code: "custom", path: ["openingHours"], message: "Open the facility on at least one day" });
    });

// GET /facilities?search=&buildingId=&status=&kind=
export const facilityFilterSchema = z.object({
    search: z.string().trim().max(100).optional(),
    buildingId: z.uuid().optional(),
    status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
    kind: z.enum(FACILITY_KINDS).optional(),
});

// GET /facilities/:id/availability?from=YYYY-MM-DD&days=1..7 (residents: same query)
export const availabilitySchema = z.object({
    from: z.iso.date("Use the format YYYY-MM-DD").optional(), // default = company today
    days: z.coerce.number().int().min(1).max(7).default(1),
});

export type FacilityDto = z.infer<typeof facilitySchema>;
export type FacilityFilterDto = z.infer<typeof facilityFilterSchema>;
export type AvailabilityDto = z.infer<typeof availabilitySchema>;
