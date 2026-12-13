/**
 * File: src/reports/reports-xlsx.ts
 * Purpose: CORE (shared by every module's reports; moved from src/maintenance/reports/ in Step 37c-1).
 *          Turns a ReportResult into an .xlsx (exceljs): a "Summary" sheet (title, generated at, filters, KPI values,
 *          then every bar list as a small table) and one sheet per report table. Same numbers as the screen.
 *          Money as 0.00, hours / percent with 1 decimal, dates in the company time zone.
 */
import ExcelJS from "exceljs";
import type { ReportCell, ReportResult, ValueType } from "./report.types.js";

// Number formats per value type
const NUM_FMT: Partial<Record<ValueType, string>> = { money: "#,##0.00", hours: "0.0", percent: "0.0", number: "#,##0.##" };

// Unit added to a header: "Avg completion (h)", "Compliance (%)", "Parts cost (QAR)"
const unit = (type?: ValueType) => (type === "hours" ? " (h)" : type === "percent" ? " (%)" : type === "money" ? " (QAR)" : "");

// A timestamp in the company time zone: "2026-12-09 14:05"
const timeIn = (iso: string, tz: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)).replace(",", "");

// Sheet names: max 31 characters, no []:*?/\ , unique
function sheetName(title: string, used: Set<string>) {
    const base = title.replace(/[[\]:*?/\\]/g, " ").slice(0, 28).trim() || "Sheet";
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base} ${i}`;
    used.add(name);
    return name;
}

export async function buildReportWorkbook(report: ReportResult): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const used = new Set<string>();
    const cell = (value: ReportCell, type?: ValueType) => (value === null ? "" : type === "date" && typeof value === "string" ? timeIn(value, report.timeZone) : value);

    // ---------- Summary ----------
    const summary = workbook.addWorksheet(sheetName("Summary", used));
    summary.columns = [{ width: 36 }, { width: 22 }, { width: 40 }];
    summary.addRow([report.title]).font = { bold: true, size: 14 };
    summary.addRow(["Generated", timeIn(report.generatedAt, report.timeZone), report.timeZone]);
    for (const f of report.filters) summary.addRow([f.label, f.value]);
    summary.addRow([]);
    summary.addRow(["Key figures"]).font = { bold: true };
    for (const k of report.kpis) {
        const row = summary.addRow([`${k.label}${unit(k.type)}`, k.value ?? "", k.hint ?? ""]);
        if (k.type && NUM_FMT[k.type]) row.getCell(2).numFmt = NUM_FMT[k.type]!;
    }
    for (const bars of report.bars) {
        summary.addRow([]);
        summary.addRow([`${bars.title}${unit(bars.type)}`]).font = { bold: true };
        for (const item of bars.items) summary.addRow([item.label, item.value]);
    }

    // ---------- One sheet per table ----------
    for (const t of report.tables) {
        const sheet = workbook.addWorksheet(sheetName(t.title, used));
        sheet.columns = t.columns.map((c) => ({ header: `${c.label}${unit(c.type)}`, key: c.key, width: Math.max(12, c.label.length + 6) }));
        sheet.getRow(1).font = { bold: true };
        for (const row of t.rows) sheet.addRow(Object.fromEntries(t.columns.map((c) => [c.key, cell(row[c.key] ?? null, c.type)])));
        t.columns.forEach((c, i) => {
            if (c.type && NUM_FMT[c.type]) sheet.getColumn(i + 1).numFmt = NUM_FMT[c.type]!;
        });
        if (t.totalRows) sheet.addRow([`Showing ${t.rows.length} of ${t.totalRows} rows — narrow the filters to see the rest`]);
    }

    return Buffer.from(await workbook.xlsx.writeBuffer());
}
