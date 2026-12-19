/**
 * File: src/email/templates/notification.ts
 * Purpose: A notification of the resident app as an email (Step 44, English only like every email).
 */
import { emailLayout, esc, paragraph } from "./layout.js";

export const notificationEmail = (o: { company: string; phone: string | null; name: string; title: string; body: string }) => ({
    subject: o.title,
    html: emailLayout({ company: o.company, phone: o.phone, title: o.title, body: paragraph(`Dear ${esc(o.name)},`) + paragraph(esc(o.body)) + paragraph("You can see the details in your resident portal.") }),
});
