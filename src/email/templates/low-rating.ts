/**
 * File: src/email/templates/low-rating.ts
 * Purpose: "A resident gave 1 or 2 stars" to the building's office (Step 43).
 */
import { emailLayout, facts, paragraph } from "./layout.js";

export type LowRatingText = { company: string; phone: string | null; code: string; title: string; stars: number; comment: string | null; residentName: string; place: string; doneBy: string };

export const lowRatingEmail = (o: LowRatingText) => ({
    subject: `Low rating: ${o.code} (${o.stars} of 5)`,
    html: emailLayout({
        company: o.company,
        phone: o.phone,
        title: `A resident gave ${o.stars} of 5 stars`,
        body:
            paragraph("Please contact the resident, then mark the rating as handled on the Ratings page.") +
            facts([
                ["Job", `${o.code} — ${o.title}`],
                ["Place", o.place],
                ["Resident", o.residentName],
                ["Done by", o.doneBy],
                ["Comment", o.comment ?? "No comment"],
            ]),
    }),
});
