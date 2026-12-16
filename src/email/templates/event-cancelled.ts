/**
 * File: src/email/templates/event-cancelled.ts
 * Purpose: "The event is cancelled" to a resident who answered "going" (Step 42).
 */
import { emailLayout, esc, facts, paragraph } from "./layout.js";

export type EventCancelledText = { company: string; phone: string | null; residentName: string; title: string; when: string; place: string; reason: string };

export const eventCancelledEmail = (o: EventCancelledText) => ({
    subject: `Cancelled: ${o.title}`,
    html: emailLayout({
        company: o.company,
        phone: o.phone,
        title: "This event is cancelled",
        body:
            paragraph(`Dear ${esc(o.residentName)},`) +
            paragraph("We are sorry: an event you planned to attend will not take place.") +
            facts([
                ["Event", o.title],
                ["Was planned for", o.when],
                ["Place", o.place],
                ["Reason", o.reason],
            ]),
    }),
});
