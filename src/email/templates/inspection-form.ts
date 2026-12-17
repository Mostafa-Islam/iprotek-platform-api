/**
 * File: src/email/templates/inspection-form.ts
 * Purpose: The signed move-in / move-out form to the resident, with the PDF attached (Step 43).
 */
import { emailLayout, esc, facts, paragraph } from "./layout.js";

export type InspectionFormText = { company: string; phone: string | null; residentName: string; kind: "MOVE_IN" | "MOVE_OUT"; code: string; place: string };

export const inspectionFormEmail = (o: InspectionFormText) => {
    const name = o.kind === "MOVE_IN" ? "Move-in form" : "Move-out form";
    return {
        subject: `${name} ${o.code}`,
        html: emailLayout({
            company: o.company,
            phone: o.phone,
            title: name,
            body:
                paragraph(`Dear ${esc(o.residentName)},`) +
                paragraph("The form of your unit is attached as a PDF. Please keep it for your records.") +
                facts([
                    ["Form", o.code],
                    ["Unit", o.place],
                ]),
        }),
    };
};
