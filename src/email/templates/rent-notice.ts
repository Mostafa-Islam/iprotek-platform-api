/**
 * File: src/email/templates/rent-notice.ts
 * Purpose: The overdue rent notice to the Master Tenant, and its two reminders. One title per stage.
 */
import { emailLayout, esc, facts, paragraph } from "./layout.js";

export type RentNoticeText = {
    company: string;
    phone: string | null;
    tenantName: string;
    stage: "OVERDUE" | "REMINDER_1" | "REMINDER_2";
    contractCode: string;
    unitNumber: string;
    buildingName: string;
    period: string; // "01 Dec 2026 – 31 Dec 2026"
    dueDate: string; // "01 Dec 2026"
    balance: string; // "QAR 9,000.00"
};

const TITLE: Record<RentNoticeText["stage"], string> = { OVERDUE: "Your rent is overdue", REMINDER_1: "Reminder: your rent is overdue", REMINDER_2: "Second reminder: your rent is overdue" };

export const rentNoticeEmail = (o: RentNoticeText) => ({
    subject: `${TITLE[o.stage]} — ${o.unitNumber}, due ${o.dueDate}`,
    html: emailLayout({
        company: o.company,
        phone: o.phone,
        title: TITLE[o.stage],
        body:
            paragraph(`Dear ${esc(o.tenantName)},`) +
            paragraph("We have not received the full payment of this rent yet:") +
            facts([
                ["Unit", `${o.unitNumber}, ${o.buildingName}`],
                ["Contract", o.contractCode],
                ["Period", o.period],
                ["Due date", o.dueDate],
                ["Still to pay", o.balance],
            ]) +
            paragraph("Please pay it as soon as possible. If you paid in the last few days, please ignore this message."),
    }),
});
