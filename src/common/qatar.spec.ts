/**
 * File: src/common/qatar.spec.ts
 * Purpose: Unit tests for the shared Qatar rules (phone format, +974 = 8 digits, QID = 11 digits,
 *          ID type + number together) used by the admin, resident, staff and vendor schemas.
 */
import { z } from "zod";
import { checkPhone, checkQatarRules, idTypeField, phoneProblem } from "./qatar.js";

// A small schema like the people schemas, to see the messages per field
const person = z
    .object({ phone: z.string().nullish(), idType: idTypeField, idNumber: z.string().nullish() })
    .superRefine(checkQatarRules);
const problems = (value: unknown) =>
    (person.safeParse(value).error?.issues ?? []).map((i) => `${String(i.path[0])}: ${i.message}`);

describe("phoneProblem", () => {
    it("accepts +974 with 8 digits and any other country code with 7 to 12 digits", () => {
        expect(phoneProblem("+974 55123456")).toBeNull();
        expect(phoneProblem("+91 9876543210")).toBeNull();
        expect(phoneProblem("+1 2025550123")).toBeNull(); // not in the form's list, still a valid code
        expect(phoneProblem("+1234 1234567")).toBeNull();
    });

    it("refuses a +974 number without 8 digits", () => {
        expect(phoneProblem("+974 5512345")).toBe("Qatar numbers have 8 digits");
        expect(phoneProblem("+974 551234567")).toBe("Qatar numbers have 8 digits");
    });

    it("refuses anything that isn't country code, space, 7 to 12 digits", () => {
        const format = "Write the phone as +974 55123456 (country code, space, 7 to 12 digits)";
        expect(phoneProblem("55123456")).toBe(format); // no country code
        expect(phoneProblem("+974 5512-3456")).toBe(format); // not digits only
        expect(phoneProblem("+12345 1234567")).toBe(format); // code too long
        expect(phoneProblem("+91 123456")).toBe(format); // too short
        expect(phoneProblem("+91 1234567890123")).toBe(format); // too long
    });
});

describe("checkQatarRules", () => {
    it("passes a valid person and an empty optional phone / ID", () => {
        expect(problems({ phone: "+974 55123456", idType: "QID", idNumber: "28412345678" })).toEqual([]);
        expect(problems({ phone: null, idType: null, idNumber: null })).toEqual([]);
        expect(problems({ phone: "+971 501234567", idType: "Passport", idNumber: "N1234567" })).toEqual([]);
    });

    it("puts each problem on its field", () => {
        expect(problems({ phone: "+974 5512", idType: null, idNumber: null })).toEqual(["phone: Qatar numbers have 8 digits"]);
        expect(problems({ phone: null, idType: "QID", idNumber: "123" })).toEqual(["idNumber: QID must be 11 digits"]);
        expect(problems({ phone: null, idType: "QID", idNumber: null })).toEqual(["idNumber: Enter the ID number"]);
        expect(problems({ phone: null, idType: null, idNumber: "123" })).toEqual(["idType: Select the ID type"]);
    });

    it("accepts only the known ID types", () => {
        expect(problems({ idType: "Visa", idNumber: "1" })[0]).toMatch(/^idType: Use one of: QID, Passport/);
    });

    it("checkPhone uses the field name it is given", () => {
        const vendor = z.object({ mobile: z.string() }).superRefine((d, ctx) => checkPhone(d.mobile, ctx, "mobile"));
        expect(vendor.safeParse({ mobile: "+974 123" }).error?.issues[0].path).toEqual(["mobile"]);
    });
});
