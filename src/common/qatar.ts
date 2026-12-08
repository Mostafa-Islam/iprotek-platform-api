/**
 * File: src/common/qatar.ts
 * Purpose: Qatar rules for people and vendors, used by the admin, resident, staff and vendor schemas
 *          (and so by the bulk import, which runs the same schemas). Same rules and messages as the
 *          front end config/qatar.ts — ⚠ ID_TYPES is a COPY of the front-end list: change both.
 *            - phone as stored: "+<1–4 digit country code> <7–12 digits>", e.g. "+974 55123456"
 *            - +974 numbers have exactly 8 digits (other countries: any valid code, 7–12 digits)
 *            - QID has 11 digits; ID type and ID number go together
 */
import { z } from "zod";

// ID types (⚠ same list as the front end config/qatar.ts)
export const ID_TYPES = ["QID", "Passport", "Employee ID", "Work Permit", "Driving License", "Other"] as const;

// "+974 55123456": "+" and 1–4 digits, one space, the digits (7–12, checked below)
const PHONE_FORMAT = /^\+(\d{1,4}) (\d+)$/;

// Fields the people rules look at (part of a bigger schema)
type PersonFields = { phone?: string | null; idType?: string | null; idNumber?: string | null };

// The problem with a stored phone, or null when it is fine
export function phoneProblem(phone: string): string | null {
    const match = PHONE_FORMAT.exec(phone);
    const format = "Write the phone as +974 55123456 (country code, space, 7 to 12 digits)";
    if (!match) return format;
    // +974 → exactly 8 digits (the clearer message, also for "+974 1234"); other codes 7–12
    if (match[1] === "974") return match[2].length === 8 ? null : "Qatar numbers have 8 digits";
    return match[2].length >= 7 && match[2].length <= 12 ? null : format;
}

// Phone rule for a schema's superRefine (empty = nothing to check; required-ness is the schema's job)
export function checkPhone(phone: string | null | undefined, ctx: z.RefinementCtx, path = "phone") {
    const problem = phone ? phoneProblem(phone) : null;
    if (problem) ctx.addIssue({ code: "custom", path: [path], message: problem });
}

// People rules for a schema's superRefine: phone, QID = 11 digits, ID type + number together
export function checkQatarRules(d: PersonFields, ctx: z.RefinementCtx) {
    checkPhone(d.phone, ctx);
    if (d.idType === "QID" && d.idNumber && !/^\d{11}$/.test(d.idNumber)) {
        ctx.addIssue({ code: "custom", path: ["idNumber"], message: "QID must be 11 digits" });
    }
    if (d.idType && !d.idNumber) ctx.addIssue({ code: "custom", path: ["idNumber"], message: "Enter the ID number" });
    if (!d.idType && d.idNumber) ctx.addIssue({ code: "custom", path: ["idType"], message: "Select the ID type" });
}

// Schema field for the ID type: one of ID_TYPES, or null / missing = none
export const idTypeField = z.enum(ID_TYPES, { error: `Use one of: ${ID_TYPES.join(", ")}` }).nullish();
