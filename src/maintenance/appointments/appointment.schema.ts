/**
 * File: src/maintenance/appointments/appointment.schema.ts
 * Purpose: Rules for the appointment bodies and list filters (Step 35):
 *          office  — POST /work-orders/:id/appointments, POST /appointments/:id/schedule | confirm | done | no-access | cancel,
 *                    PATCH /appointments/:id, GET /appointments?…
 *          resident — POST /my-appointments/:id/confirm | request-change
 *          The time rules (steps, past, length) are checked by visitWindow() in appointment-rules.ts (the service).
 */
import { z } from "zod";

// Same values as the AppointmentStatus enum in schema.prisma
export const APPOINTMENT_STATUSES = ["TO_BOOK", "PROPOSED", "CONFIRMED", "DONE", "NO_ACCESS", "CANCELLED"] as const;
type Status = (typeof APPOINTMENT_STATUSES)[number];

// The list's quick views (dashboard links use the same ones)
export const APPOINTMENT_VIEWS = ["to-book", "today", "week", "no-access"] as const;

// "No access" view = the last 30 days (older ones are history)
export const NO_ACCESS_DAYS = 30;

// The first words of the 409 for a technician clash → the front end shows "Save anyway" (sends allowClash: true)
export const CLASH_PREFIX = "Visit clash:";

// Date + time window in the company time zone ("2026-12-14", "09:00", "11:00")
const windowFields = {
    date: z.iso.date("Use the format YYYY-MM-DD"),
    start: z.string().trim(),
    end: z.string().trim(),
};

const note = z.string().trim().max(1000);

// POST /work-orders/:id/appointments → a new appointment (TO_BOOK, or with a time at once)
export const createAppointmentSchema = z
    .object({
        contactResidentId: z.uuid().nullish(), // empty = the default contact (pickContact)
        notes: note.nullish(),
        date: windowFields.date.nullish(),
        start: z.string().trim().nullish(),
        end: z.string().trim().nullish(),
        confirmed: z.boolean().default(false), // agreed with the resident by phone → CONFIRMED
        allowClash: z.boolean().default(false), // "Save anyway" after the clash warning
    })
    .superRefine((v, ctx) => {
        const given = [v.date, v.start, v.end].filter(Boolean).length;
        if (given > 0 && given < 3) ctx.addIssue({ code: "custom", path: ["date"], message: "Give the date, start and end time — or none to book later" });
        if (given === 0 && v.confirmed) ctx.addIssue({ code: "custom", path: ["date"], message: "Choose a time to confirm" });
    });

// POST /appointments/:id/schedule → book a time, or reschedule (a visit that already had a time)
export const scheduleSchema = z.object({
    ...windowFields,
    confirmed: z.boolean().default(false),
    allowClash: z.boolean().default(false),
    note: note.nullish(), // why it moved ("resident travelling")
});

// POST /appointments/:id/confirm (office, after a phone call) · POST /appointments/:id/done
export const optionalNoteSchema = z.object({ note: note.nullish() });

// POST /appointments/:id/no-access · /cancel → the reason is required
export const reasonSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(1000) });

// PATCH /appointments/:id → contact person and office notes (open appointments only)
export const updateAppointmentSchema = z.object({
    contactResidentId: z.uuid().nullish(),
    notes: note.nullish(),
});

// POST /my-appointments/:id/request-change → the resident's note is required
export const requestChangeSchema = z.object({ note: z.string().trim().min(5, "Tell us which days or times suit you").max(1000) });

// GET /appointments?view=to-book&status=PROPOSED,CONFIRMED&buildingId=…&staffId=…&search=…
export const appointmentFilterSchema = z.object({
    view: z.enum(APPOINTMENT_VIEWS).optional(),
    status: z
        .string()
        .optional()
        .transform((value, ctx) => {
            if (!value) return undefined;
            const list = value.split(",").map((s) => s.trim());
            const unknown = list.filter((s) => !(APPOINTMENT_STATUSES as readonly string[]).includes(s));
            if (unknown.length) ctx.addIssue({ code: "custom", message: `Unknown status: ${unknown.join(", ")}` });
            return list as Status[];
        }),
    buildingId: z.uuid().optional(),
    staffId: z.uuid().optional(), // visits of one technician
    workOrderId: z.uuid().optional(),
    search: z.string().trim().max(100).optional(), // WO number, unit number or contact name
});

// TypeScript types made from the schemas
export type CreateAppointmentDto = z.infer<typeof createAppointmentSchema>;
export type ScheduleDto = z.infer<typeof scheduleSchema>;
export type OptionalNoteDto = z.infer<typeof optionalNoteSchema>;
export type ReasonDto = z.infer<typeof reasonSchema>;
export type UpdateAppointmentDto = z.infer<typeof updateAppointmentSchema>;
export type RequestChangeDto = z.infer<typeof requestChangeSchema>;
export type AppointmentFilterDto = z.infer<typeof appointmentFilterSchema>;
