/**
 * File: src/email/templates/owner-report.ts
 * Purpose: The email that carries the monthly owner report (the PDF is attached). No amounts in the text: they are in the PDF.
 */
import { emailLayout, esc, paragraph } from "./layout.js";

export const ownerReportEmail = (o: { company: string; phone: string | null; ownerName: string; monthText: string; buildingName: string; agreementCode: string }) => ({
    subject: `Owner report ${o.monthText} — ${o.buildingName} (${o.agreementCode})`,
    html: emailLayout({
        company: o.company,
        phone: o.phone,
        title: `Owner report — ${o.monthText}`,
        body:
            paragraph(`Dear ${esc(o.ownerName)},`) +
            paragraph(`Please find attached the report of ${esc(o.buildingName)} for ${esc(o.monthText)}: the rent collected, our invoice, the rent still to be paid per unit and the cheques of the next month.`) +
            paragraph("Please contact us if you have any questions."),
    }),
});
