/**
 * File: src/email/templates/test-email.ts
 * Purpose: The "Send test email" of the Super Admin portal: shows that the mail server and the company's sender name work.
 */
import { emailLayout, esc, paragraph } from "./layout.js";

export const testEmail = (o: { company: string; sentBy: string }) => ({
    subject: `Test email from ${o.company}`,
    html: emailLayout({ company: o.company, title: "Email works", body: paragraph(`This is a test sent by ${esc(o.sentBy)} from the iProtek Admin portal.`) + paragraph("There is nothing else to do.") }),
});
