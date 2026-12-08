/**
 * File: src/import/xlsx.spec.ts
 * Purpose: Unit tests of the Excel side (no database): the byte check (a real .xlsx zip, not a renamed file),
 *          cell values → text, and a template round trip (build → fill in → read back: headers in any order,
 *          the example row ignored, empty rows skipped, missing required column and too many rows refused).
 */
import ExcelJS from "exceljs";
import type { ImportColumn } from "./import.types.js";
import { assertXlsx, buildTemplate, cellText, inspectZip, MAX_ROWS, readUpload } from "./xlsx.js";

const COLUMNS: ImportColumn[] = [
    { key: "name", header: "Name", required: true, example: "Ahmed", help: "Name" },
    { key: "code", header: "Building code", required: true, example: "BLD-001", help: "Code", list: "buildings", text: true },
    { key: "note", header: "Note", example: "", help: "Optional" },
];

// A workbook made with exceljs → bytes
async function workbookBytes(fill: (ws: ExcelJS.Worksheet) => void) {
    const wb = new ExcelJS.Workbook();
    fill(wb.addWorksheet("Data"));
    return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("byte check", () => {
    it("accepts a real workbook and reads its parts", async () => {
        const bytes = await workbookBytes((ws) => ws.addRow(["Name"]));
        const zip = inspectZip(bytes);
        expect(zip?.names).toContain("xl/workbook.xml");
        expect(() => assertXlsx(bytes)).not.toThrow();
    });

    it("refuses other files, even named .xlsx", () => {
        expect(inspectZip(Buffer.from("Name,Code\nAhmed,BLD-001"))).toBeNull();
        expect(() => assertXlsx(Buffer.from("%PDF-1.7 ..."))).toThrow(/not an Excel/);
        // A zip without the workbook parts (e.g. a .docx) → refused
        const fake = Buffer.alloc(30);
        fake.writeUInt32LE(0x04034b50, 0);
        expect(() => assertXlsx(fake)).toThrow(/not an Excel/);
    });
});

describe("cell text", () => {
    it("turns every kind of cell into text", () => {
        expect(cellText(new Date(Date.UTC(2026, 2, 1)))).toBe("2026-03-01");
        expect(cellText(55123456)).toBe("55123456");
        expect(cellText(true)).toBe("Yes");
        expect(cellText({ text: "a@b.qa", hyperlink: "mailto:a@b.qa" })).toBe("a@b.qa");
        expect(cellText({ richText: [{ text: "Pearl " }, { text: "Tower" }] })).toBe("Pearl Tower");
        expect(cellText({ formula: "1+1", result: 2 })).toBe("2");
        expect(cellText(null)).toBe("");
    });
});

describe("template round trip", () => {
    it("builds the template and reads a filled copy back", async () => {
        const template = await buildTemplate("Test", COLUMNS, { buildings: ["BLD-001", "BLD-002"] });
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(template as unknown as ExcelJS.Buffer);
        expect(wb.worksheets.map((w) => w.name)).toEqual(["Data", "Lists", "Instructions"]);
        const data = wb.getWorksheet("Data")!;
        expect(data.getRow(1).getCell(1).value).toBe("Name *");

        // Fill: row 2 example left as it is, an empty row, two real rows
        data.addRow([]);
        data.addRow(["Mona", "BLD-002", "first"]);
        data.addRow(["Omar", "bld-001", ""]);
        const rows = await readUpload(Buffer.from(await wb.xlsx.writeBuffer()), COLUMNS);
        expect(rows).toEqual([
            { row: 4, cells: { name: "Mona", code: "BLD-002", note: "first" } },
            { row: 5, cells: { name: "Omar", code: "bld-001", note: "" } },
        ]);
    });

    it("matches headers in any order and without the *", async () => {
        const bytes = await workbookBytes((ws) => {
            ws.addRow(["building CODE", "Name"]);
            ws.addRow(["BLD-001", "Sara"]);
        });
        expect((await readUpload(bytes, COLUMNS))[0].cells).toEqual({ name: "Sara", code: "BLD-001", note: "" });
    });

    it("refuses a missing required column, an empty sheet and too many rows", async () => {
        const noCode = await workbookBytes((ws) => ws.addRow(["Name"]));
        await expect(readUpload(noCode, COLUMNS)).rejects.toThrow(/Missing column\(s\): Building code/);

        const empty = await workbookBytes((ws) => ws.addRow(["Name", "Building code"]));
        await expect(readUpload(empty, COLUMNS)).rejects.toThrow(/no data rows/);

        const big = await workbookBytes((ws) => {
            ws.addRow(["Name", "Building code"]);
            for (let i = 0; i <= MAX_ROWS; i++) ws.addRow([`Person ${i}`, "BLD-001"]);
        });
        await expect(readUpload(big, COLUMNS)).rejects.toThrow(/more than 2,000 rows/);
    });
});
