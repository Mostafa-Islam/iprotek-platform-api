/**
 * File: src/import/row-helpers.spec.ts
 * Purpose: Unit tests of the import row helpers (no database): numbers, dates, yes / no, lists, phones,
 *          options, the row reader's column problems, the example / empty rows, required cells,
 *          duplicates inside the file and zod issues → columns.
 */
import { z } from "zod";
import type { ImportColumn, StoredRow } from "./import.types.js";
import {
    findDuplicates,
    isBlankRow,
    isExampleRow,
    normalizePhone,
    parseDate,
    parseNumber,
    parseYesNo,
    pickOption,
    requiredIssues,
    RowReader,
    slug,
    splitList,
    zodIssues,
} from "./row-helpers.js";

const COLUMNS: ImportColumn[] = [
    { key: "name", header: "Name", required: true, example: "Ahmed", help: "" },
    { key: "email", header: "Email", example: "a@b.qa", help: "" },
];

describe("cell values", () => {
    it("reads numbers with thousands separators and refuses text", () => {
        expect(parseNumber("1,234.50")).toBe(1234.5);
        expect(parseNumber(" 12 ")).toBe(12);
        expect(parseNumber("12abc")).toBeNull();
    });

    it("reads ISO and day-first dates and refuses impossible days", () => {
        expect(parseDate("2026-03-01")).toBe("2026-03-01");
        expect(parseDate("1/3/2026")).toBe("2026-03-01");
        expect(parseDate("31-12-2026")).toBe("2026-12-31");
        expect(parseDate("31/02/2026")).toBeNull();
        expect(parseDate("March 1")).toBeNull();
    });

    it("reads yes / no", () => {
        expect(parseYesNo("Yes")).toBe(true);
        expect(parseYesNo("n")).toBe(false);
        expect(parseYesNo("maybe")).toBeNull();
    });

    it("splits comma lists without empties or repeats", () => {
        expect(splitList("HVAC, Plumbing,, HVAC ; General")).toEqual(["HVAC", "Plumbing", "General"]);
    });

    it("stores phones like the forms (+974 by default)", () => {
        expect(normalizePhone("5512 3456")).toBe("+974 55123456");
        expect(normalizePhone("+974 5512-3456")).toBe("+974 55123456");
        expect(normalizePhone("+97455123456")).toBe("+974 55123456");
        expect(normalizePhone("+91 98765 43210")).toBe("+91 9876543210");
    });

    it("picks options by label or value, any case", () => {
        const options = [{ value: "owner", label: "Unit Owner" }];
        expect(pickOption("unit owner", options)).toBe("owner");
        expect(pickOption("OWNER", options)).toBe("owner");
        expect(pickOption("Tenant", options)).toBeNull();
        expect(slug(" Plant Room ")).toBe("plant-room");
    });
});

describe("RowReader", () => {
    it("collects one problem per wrong column and keeps the good values", () => {
        const r = new RowReader({ cost: "abc", when: "2026-13-01", member: "maybe", phone: "5512", kind: "x", ok: "Yes" });
        expect(r.number("cost")).toBeNull();
        expect(r.date("when")).toBeNull();
        expect(r.yesNo("member", false)).toBe(false);
        r.phone("phone");
        r.option("kind", [{ value: "A", label: "Alpha" }]);
        expect(r.yesNo("ok", false)).toBe(true);
        expect(r.issues.map((i) => i.column)).toEqual(["cost", "when", "member", "phone", "kind"]);
        expect(r.issues.find((i) => i.column === "phone")?.message).toBe("Qatar numbers have 8 digits");
    });

    it("needs ID type and number together, from the known types", () => {
        const r = new RowReader({ idType: "QID", idNumber: "" });
        r.idFields("idType", "idNumber");
        expect(r.issues).toEqual([{ column: "idNumber", message: "Enter the ID number" }]);
        const other = new RowReader({ idType: "Visa", idNumber: "1" });
        other.idFields("idType", "idNumber");
        expect(other.issues[0].column).toBe("idType");
    });

    it("returns the body only when there were no problems", () => {
        expect(new RowReader({}).result({ a: 1 })).toEqual({ ok: true, dto: { a: 1 } });
        const r = new RowReader({});
        r.add("x", "bad");
        expect(r.result({ a: 1 }).ok).toBe(false);
        expect(new RowReader({}).failed().issues).toHaveLength(1);
    });
});

describe("whole-file checks", () => {
    it("spots empty rows and the unchanged example row", () => {
        expect(isBlankRow({ name: " ", email: "" })).toBe(true);
        expect(isExampleRow({ name: "Ahmed", email: "a@b.qa" }, COLUMNS)).toBe(true);
        expect(isExampleRow({ name: "Ahmed", email: "other@b.qa" }, COLUMNS)).toBe(false);
    });

    it("lists empty required cells", () => {
        expect(requiredIssues(COLUMNS, { name: "", email: "x" })).toEqual([{ column: "name", message: "Required" }]);
    });

    it("flags later rows that repeat an earlier row (case and spaces ignored, empties skipped)", () => {
        const rows: StoredRow[] = [
            { row: 2, cells: { b: "BLD-001", u: "U-01", email: "A@x.qa" } },
            { row: 3, cells: { b: "bld-001", u: "u-01 ", email: "" } },
            { row: 4, cells: { b: "BLD-002", u: "U-01", email: "a@X.qa" } },
            { row: 5, cells: { b: "BLD-002", u: "U-02", email: "" } },
        ];
        const found = findDuplicates(rows, [
            { columns: ["b", "u"], label: "building and unit number" },
            { columns: ["email"], label: "email" },
        ]);
        expect(found.get(3)).toEqual([{ column: "u", message: "Same building and unit number as row 2" }]);
        expect(found.get(4)).toEqual([{ column: "email", message: "Same email as row 2" }]);
        expect(found.has(5)).toBe(false);
    });

    it("maps zod issues to columns with plain size messages", () => {
        const schema = z.object({ name: z.string().min(2), unitId: z.string().min(1, "Select a unit"), other: z.number() });
        const result = schema.safeParse({ name: "A", unitId: "", other: "x" });
        if (result.success) throw new Error("should fail");
        expect(zodIssues(result.error, ["name", "unitNumber"], { unitId: "unitNumber" })).toEqual([
            { column: "name", message: "At least 2 characters" },
            { column: "unitNumber", message: "Select a unit" },
            { column: null, message: expect.any(String) },
        ]);
    });
});
