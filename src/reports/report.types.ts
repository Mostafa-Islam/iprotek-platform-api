/**
 * File: src/reports/report.types.ts
 * Purpose: ONE result shape for every report (CORE — every module's reports use it; moved here from
 *          src/maintenance/reports/ in Step 37c-1): the applied filters (readable), KPI tiles, bar lists and tables.
 *          The front end draws any report from it (core features/reports/components/report-view.tsx) and the
 *          Excel export writes the same data (reports-xlsx.ts) → the screen, the print page and the file always match.
 *          ⚠ Mirrored by the front end features/reports/types.ts — change both.
 */

// How a value is shown: money = QAR, percent = "85.5 %", hours = "12.3 h", date = a timestamp in the company time zone
export type ValueType = "text" | "number" | "money" | "percent" | "hours" | "date";

export type ReportKpi = {
    label: string;
    value: number | null; // null = nothing to measure ("—")
    type?: ValueType;
    hint?: string; // small line under the number
    tone?: "primary" | "success" | "warning" | "danger" | "purple" | "indigo" | "teal";
};

export type ReportBars = { title: string; type?: ValueType; items: { label: string; value: number }[] };

export type ReportColumn = {
    key: string;
    label: string;
    type?: ValueType;
    hrefKey?: string; // row[hrefKey] = a page of the app (e.g. "/work-orders/<id>") → the cell is a link
};

export type ReportCell = string | number | null;

export type ReportTable = {
    title: string;
    description?: string;
    columns: ReportColumn[];
    rows: Record<string, ReportCell>[];
    totalRows?: number; // set when the rows were cut (more than shown)
};

export type ReportResult = {
    key: string;
    title: string;
    generatedAt: string; // ISO
    timeZone: string;
    filters: { label: string; value: string }[];
    kpis: ReportKpi[];
    bars: ReportBars[];
    tables: ReportTable[];
};
