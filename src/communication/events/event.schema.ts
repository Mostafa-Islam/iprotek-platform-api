/**
 * File: src/communication/events/event.schema.ts
 * Purpose: Bodies of the event routes. Times are typed in the company time zone ("2026-12-20T18:00"). The place is a common area
 *          (placeUnitId) or free text. Without answers (rsvpEnabled false) the deadline and capacity are dropped.
 */
import { z } from "zod";
import { audienceSchema, bodyField, localDateTime, titleField } from "../audience/audience.schema.js";
import { MAX_GUESTS } from "./rsvp-rules.js";

const orNull = <T>(v: T | null | undefined) => v ?? null;

export const eventSchema = z
    .object({
        title: titleField,
        description: bodyField,
        placeUnitId: z.uuid().nullish().transform(orNull),
        placeText: z.string().trim().max(200, "Maximum 200 characters").default(""),
        startsAt: localDateTime,
        endsAt: localDateTime,
        rsvpEnabled: z.boolean().default(false),
        rsvpDeadline: localDateTime.nullish().transform(orNull),
        capacity: z.int("Whole number").min(1, "At least 1").max(100_000, "Too large").nullish().transform(orNull),
        audience: audienceSchema,
    })
    // The same text format → they compare like dates
    .refine((e) => e.endsAt > e.startsAt, { message: "The end must be after the start", path: ["endsAt"] })
    .refine((e) => !e.rsvpDeadline || e.rsvpDeadline <= e.startsAt, { message: "The last day to answer must be before the start", path: ["rsvpDeadline"] })
    .refine((e) => e.placeUnitId || e.placeText.length > 0, { message: "Choose a common area or type a place", path: ["placeText"] })
    .transform((e) => (e.rsvpEnabled ? e : { ...e, rsvpDeadline: null, capacity: null }));
export type EventDto = z.infer<typeof eventSchema>;

export const cancelEventSchema = z.object({ reason: z.string().trim().min(5, "At least 5 characters").max(500, "Maximum 500 characters") });
export type CancelEventDto = z.infer<typeof cancelEventSchema>;

// A resident's answer; guests only count when going
export const rsvpSchema = z
    .object({ answer: z.enum(["GOING", "NOT_GOING"]), guests: z.int("Whole number").min(0, "0 or more").max(MAX_GUESTS, `At most ${MAX_GUESTS} guests`).default(0) })
    .transform((r) => (r.answer === "GOING" ? r : { ...r, guests: 0 }));
export type RsvpDto = z.infer<typeof rsvpSchema>;
