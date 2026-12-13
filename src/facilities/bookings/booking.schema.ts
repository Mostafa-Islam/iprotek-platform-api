/**
 * File: src/facilities/bookings/booking.schema.ts
 * Purpose: Rules for the booking bodies and list filters (Step 37, module "facilities"):
 *          office   — POST /bookings (on behalf of a resident), POST /bookings/:id/approve | reject | cancel | complete |
 *                     no-show, PATCH /bookings/:id (office notes), GET /bookings?…
 *          resident — POST /my-bookings, POST /my-bookings/:id/cancel
 *          The time rules (hours, slots, notice, limits, capacity…) are checked by booking-rules.ts in the service.
 */
import { z } from "zod";

// Same values as the FacilityBookingStatus enum in schema.prisma
export const BOOKING_STATUSES = ["REQUESTED", "CONFIRMED", "COMPLETED", "NO_SHOW", "CANCELLED", "REJECTED"] as const;
type Status = (typeof BOOKING_STATUSES)[number];

// The list's quick views (dashboard links use the same ones)
export const BOOKING_VIEWS = ["to-approve", "today", "upcoming", "closure", "ended"] as const;

// "upcoming" view = the next 14 days
export const UPCOMING_DAYS = 14;

// Override reason: as long as the other "against the rule" reasons (DLP override)
export const OVERRIDE_REASON_MIN = 10;

const note = z.string().trim().max(1000);

// Date + time in the company time zone ("2026-12-14", "18:00", "20:00"; end may be "24:00")
const windowFields = {
    date: z.iso.date("Use the format YYYY-MM-DD"),
    start: z.string().trim(),
    end: z.string().trim(),
};

// POST /my-bookings → a resident books for their own unit
export const myBookingSchema = z.object({
    facilityId: z.uuid(),
    ...windowFields,
    guests: z.number().int().min(0).max(50).default(0),
    notes: note.nullish(),
});

// POST /bookings → the office books for a current resident (always CONFIRMED)
export const officeBookingSchema = z.object({
    facilityId: z.uuid(),
    residentId: z.uuid("Choose the resident"),
    ...windowFields,
    guests: z.number().int().min(0).max(50).default(0),
    notes: note.nullish(),
    officeNotes: note.nullish(),
    // Book past notice / advance window / limits (facilities.approve) — written in the audit row
    overrideReason: z.string().trim().min(OVERRIDE_REASON_MIN, `Give a reason of at least ${OVERRIDE_REASON_MIN} characters`).max(500).nullish(),
});

// approve / complete → optional note · reject / office cancel → reason required · no-show → optional note
export const optionalNoteSchema = z.object({ note: note.nullish() });
export const reasonSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(1000) });

// PATCH /bookings/:id → office notes only
export const updateBookingSchema = z.object({ officeNotes: note.nullish() });

// GET /bookings?view=&status=&facilityId=&buildingId=&unitId=&from=&to=&search=
export const bookingFilterSchema = z.object({
    view: z.enum(BOOKING_VIEWS).optional(),
    status: z
        .string()
        .optional()
        .transform((value, ctx) => {
            if (!value) return undefined;
            const list = value.split(",").map((s) => s.trim());
            const unknown = list.filter((s) => !(BOOKING_STATUSES as readonly string[]).includes(s));
            if (unknown.length) ctx.addIssue({ code: "custom", message: `Unknown status: ${unknown.join(", ")}` });
            return list as Status[];
        }),
    facilityId: z.uuid().optional(),
    buildingId: z.uuid().optional(),
    unitId: z.uuid().optional(),
    from: z.iso.date().optional(), // booking day, company time zone
    to: z.iso.date().optional(),
    search: z.string().trim().max(100).optional(), // booking code, unit number, resident or facility name
});

export type MyBookingDto = z.infer<typeof myBookingSchema>;
export type OfficeBookingDto = z.infer<typeof officeBookingSchema>;
export type OptionalNoteDto = z.infer<typeof optionalNoteSchema>;
export type ReasonDto = z.infer<typeof reasonSchema>;
export type UpdateBookingDto = z.infer<typeof updateBookingSchema>;
export type BookingFilterDto = z.infer<typeof bookingFilterSchema>;
