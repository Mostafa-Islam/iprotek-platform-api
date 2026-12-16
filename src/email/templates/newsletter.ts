/**
 * File: src/email/templates/newsletter.ts
 * Purpose: A newsletter / memo to a resident (Step 42). bodyHtml is already safe HTML, made by the Communication module's
 *          richTextToHtml() (everything escaped, https / mailto links only).
 */
import { emailLayout, esc, paragraph } from "./layout.js";

export type NewsletterText = { company: string; phone: string | null; title: string; residentName: string; bodyHtml: string; test?: boolean };

export const newsletterEmail = (o: NewsletterText) => ({
    subject: `${o.test ? "[Test] " : ""}${o.title}`,
    html: emailLayout({ company: o.company, phone: o.phone, title: o.title, body: paragraph(`Dear ${esc(o.residentName)},`) + o.bodyHtml }),
});
