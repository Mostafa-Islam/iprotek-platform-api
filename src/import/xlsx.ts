/**
 * File: src/import/xlsx.ts
 * Purpose: Excel files for bulk import (exceljs).
 *          buildTemplate() → the .xlsx a company downloads: "Data" sheet (headers, required ones marked *,
 *                            one example row, dropdowns), "Lists" sheet (allowed values from THIS company's
 *                            data: building codes, category codes…) and an "Instructions" sheet (every column,
 *                            format, allowed values).
 *          readUpload()    → the uploaded file's rows as text. The file is checked by its BYTES first
 *                            (inspectZip: a real zip with the xlsx parts inside, and not too big once unzipped,
 *                            so a "zip bomb" is refused before exceljs opens it), never by its name / MIME type.
 */
import { BadRequestException } from "@nestjs/common";
import ExcelJS from "exceljs";
import type { ImportColumn, RowCells, StoredRow } from "./import.types.js";
import { isBlankRow, isExampleRow } from "./row-helpers.js";

// Limits of one file
export const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB upload (multer → 413 above)
export const MAX_ROWS = 2000; // data rows (empty rows and the unchanged example row don't count)
const MAX_UNZIPPED_BYTES = 20 * 1024 * 1024; // all parts together once unzipped (2,000 rows ≈ 3 MB)
const TEMPLATE_ROWS = MAX_ROWS + 1; // rows 2…2001 get the dropdowns

// ---------- Byte check ----------

// Little-endian numbers from the zip structures
const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

// Reads the zip's central directory (no unzipping): the file names and their unzipped size.
// null = not a zip we accept (wrong signature, broken directory, zip64).
export function inspectZip(bytes: Uint8Array): { names: string[]; unzippedBytes: number } | null {
    // Every zip starts with a local file header "PK\x03\x04"
    if (bytes.length < 22 || u32(bytes, 0) !== 0x04034b50) return null;

    // End of central directory record ("PK\x05\x06"), within the last 64 KB (+ its 22 bytes)
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
        if (u32(bytes, i) === 0x06054b50) {
            end = i;
            break;
        }
    }
    if (end < 0) return null;
    const count = u16(bytes, end + 10);
    const dirOffset = u32(bytes, end + 16);
    if (count === 0xffff || dirOffset === 0xffffffff) return null; // zip64: never made by Excel for 5 MB

    // Central directory entries ("PK\x01\x02")
    const names: string[] = [];
    let unzippedBytes = 0;
    let at = dirOffset;
    for (let i = 0; i < count; i++) {
        if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) return null;
        unzippedBytes += u32(bytes, at + 24);
        const nameLength = u16(bytes, at + 28);
        const extraLength = u16(bytes, at + 30);
        const commentLength = u16(bytes, at + 32);
        names.push(Buffer.from(bytes.subarray(at + 46, at + 46 + nameLength)).toString("utf8"));
        at += 46 + nameLength + extraLength + commentLength;
    }
    return { names, unzippedBytes };
}

// The upload must really be an .xlsx workbook → 400 otherwise
export function assertXlsx(bytes: Uint8Array) {
    const zip = inspectZip(bytes);
    if (!zip || !zip.names.includes("[Content_Types].xml") || !zip.names.includes("xl/workbook.xml")) {
        throw new BadRequestException("This is not an Excel (.xlsx) file — download the template and fill it in");
    }
    if (zip.unzippedBytes > MAX_UNZIPPED_BYTES) throw new BadRequestException("This file is too big once unzipped — split it into smaller files");
}

// ---------- Cell text ----------

// Any exceljs cell value → trimmed text. Dates → "YYYY-MM-DD", formulas → their result,
// links (emails often become links) → their text, rich text → joined.
export function cellText(value: ExcelJS.CellValue): string {
    if (value === null || value === undefined) return "";
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    if (typeof value === "string") return value.trim();
    if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Math.round(value * 1e6) / 1e6);
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if ("richText" in value) return value.richText.map((r) => r.text).join("").trim();
    if ("formula" in value || "sharedFormula" in value) return cellText((value as ExcelJS.CellFormulaValue).result ?? null);
    if ("hyperlink" in value) return cellText((value as ExcelJS.CellHyperlinkValue).text);
    if ("error" in value) return "";
    return "";
}

// Header text without the "*" and case → for matching the template's columns in any order
const headerKey = (text: string) => text.replace(/\*/g, "").trim().toLowerCase().replace(/\s+/g, " ");

// ---------- Read ----------

// The uploaded workbook → its data rows (Excel row numbers kept), checked against the columns
export async function readUpload(bytes: Buffer, columns: ImportColumn[]): Promise<StoredRow[]> {
    assertXlsx(bytes);

    const workbook = new ExcelJS.Workbook();
    try {
        await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
    } catch {
        throw new BadRequestException("This Excel file can't be read — save it again as .xlsx and retry");
    }
    const sheet = workbook.getWorksheet("Data");
    if (!sheet) throw new BadRequestException('The "Data" sheet is missing — use the downloaded template');

    // Header row → column keys by position (unknown headers are ignored)
    const byHeader = new Map(columns.map((c) => [headerKey(c.header), c.key]));
    const positions = new Map<number, string>();
    sheet.getRow(1).eachCell((cell, col) => {
        const key = byHeader.get(headerKey(cellText(cell.value)));
        if (key) positions.set(col, key);
    });
    const missing = columns.filter((c) => c.required && ![...positions.values()].includes(c.key));
    if (missing.length) {
        throw new BadRequestException(`Missing column(s): ${missing.map((c) => c.header).join(", ")} — use the downloaded template`);
    }

    // Data rows (row 2 on); count before keeping, so a huge sheet stops early
    const rows: StoredRow[] = [];
    for (let r = 2; r <= sheet.rowCount; r++) {
        const row = sheet.getRow(r);
        const cells: RowCells = Object.fromEntries(columns.map((c) => [c.key, ""]));
        positions.forEach((key, col) => (cells[key] = cellText(row.getCell(col).value)));
        if (isBlankRow(cells)) continue; // empty row
        if (r === 2 && isExampleRow(cells, columns)) continue; // example left as it is
        rows.push({ row: r, cells });
        if (rows.length > MAX_ROWS) {
            throw new BadRequestException(`This file has more than ${MAX_ROWS.toLocaleString("en")} rows — split it into smaller files`);
        }
    }
    if (rows.length === 0) throw new BadRequestException("The file has no data rows — fill in the Data sheet under the headers");
    return rows;
}

// ---------- Template ----------

// Data validations by range: exceljs supports it at run time ("A2:A2001") but its types only know cells
type RangeValidations = { add(range: string, validation: ExcelJS.DataValidation): void };

// Column letter of a 1-based index (1 → A, 27 → AA)
function letter(n: number): string {
    let s = "";
    for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
    return s;
}

// The template workbook for one entity
export async function buildTemplate(label: string, columns: ImportColumn[], lists: Record<string, string[]>): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "iProtek Platform";

    // ---------- Data sheet ----------
    const data = workbook.addWorksheet("Data", { views: [{ state: "frozen", ySplit: 1 }] });
    data.columns = columns.map((c) => ({ header: c.required ? `${c.header} *` : c.header, key: c.key, width: c.width ?? Math.max(14, c.header.length + 4) }));
    const header = data.getRow(1);
    header.font = { bold: true, color: { argb: "FFFFFFFF" } };
    header.eachCell((cell, col) => {
        const required = columns[col - 1]?.required;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: required ? "FF1D4ED8" : "FF64748B" } };
    });

    // Example row (ignored on upload when left unchanged), in grey italics
    const example = data.addRow(Object.fromEntries(columns.map((c) => [c.key, c.example])));
    example.font = { italic: true, color: { argb: "FF64748B" } };

    // Text columns stay text (phones, IDs, "01" level codes)
    columns.forEach((c, i) => {
        if (c.text) data.getColumn(i + 1).numFmt = "@";
    });

    // ---------- Lists sheet (allowed values) + dropdowns ----------
    const listSheet = workbook.addWorksheet("Lists", { views: [{ state: "frozen", ySplit: 1 }] });
    let listCol = 0;
    columns.forEach((c, i) => {
        const values = c.list ? lists[c.list] : undefined;
        if (!values?.length) return;
        listCol += 1;
        const head = listSheet.getCell(1, listCol);
        head.value = c.header;
        head.font = { bold: true };
        listSheet.getColumn(listCol).width = Math.max(16, c.header.length + 4);
        values.forEach((v, r) => (listSheet.getCell(r + 2, listCol).value = v));
        if (c.multi) return; // several values per cell: listed only, no dropdown
        const col = letter(i + 1);
        (data as unknown as { dataValidations: RangeValidations }).dataValidations.add(`${col}2:${col}${TEMPLATE_ROWS}`, {
            type: "list",
            allowBlank: !c.required,
            formulae: [`Lists!$${letter(listCol)}$2:$${letter(listCol)}$${values.length + 1}`],
            showErrorMessage: true,
            errorStyle: "warning", // a warning, not a block: the upload checks the value anyway
            errorTitle: c.header,
            error: "Pick a value from the list",
        });
    });

    // ---------- Instructions sheet ----------
    const help = workbook.addWorksheet("Instructions");
    help.columns = [{ width: 26 }, { width: 11 }, { width: 70 }, { width: 26 }];
    help.addRow([`${label} — bulk import`]).font = { bold: true, size: 14 };
    [
        `Fill in the "Data" sheet: one row per record, up to ${MAX_ROWS.toLocaleString("en")} rows. Don't rename the sheet or the headers.`,
        "Columns marked * are required. Row 2 is an example: replace it, delete it, or leave it unchanged (then it is ignored).",
        "Dates: YYYY-MM-DD (e.g. 2026-03-01) or DD/MM/YYYY. Lists: separate values with commas. Yes / No columns accept Yes or No.",
        'Codes and names must already exist in your company: see the dropdowns and the "Lists" sheet. Codes of new records (EMP-, AST-…) are given on import.',
        "Upload the file in Settings → Import: you see every row's problems first, and nothing is saved until you click Import.",
    ].forEach((line) => help.addRow([line]));
    help.addRow([]);
    const head = help.addRow(["Column", "Required", "Format / allowed values", "Example"]);
    head.font = { bold: true };
    columns.forEach((c) => {
        const row = help.addRow([c.header, c.required ? "Yes" : "", c.help, c.example]);
        row.alignment = { wrapText: true, vertical: "top" };
    });

    return Buffer.from(await workbook.xlsx.writeBuffer());
}
