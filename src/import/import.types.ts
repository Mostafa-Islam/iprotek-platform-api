/**
 * File: src/import/import.types.ts
 * Purpose: Shapes shared by the import framework (core) and the importers (core + modules).
 *          An importer = one Excel template (units, residents, staff, assets, vendors, parts): its columns,
 *          the company lists for the dropdowns, and two steps per row:
 *            parse()  → cell text → the service's body (codes → ids, the service's zod schema), column errors
 *            create() → the service's normal create inside the import's transaction (the SAME rules as the forms)
 *          Modules register their importers in ImportRegistry; core never imports module code (CLAUDE.md §3.1).
 */
import type { Prisma } from "../generated/prisma/client.js";
import type { Actor } from "../auth/data-scope.js";

// URL key of an entity (/import/staff/template) — the ImportEntity enum is the same in upper case
export const IMPORT_ENTITIES = ["units", "residents", "staff", "assets", "vendors", "parts"] as const;
export type ImportEntityKey = (typeof IMPORT_ENTITIES)[number];

// One column of the template
export type ImportColumn = {
    key: string; // name inside a row ("buildingCode")
    header: string; // header in the file ("Building code"); required ones get " *"
    required?: boolean; // empty cell → "Required"
    example: string; // example row (row 2, ignored when left unchanged)
    help: string; // Instructions sheet: format and allowed values
    list?: string; // allowed values: name of a list returned by lists() → "Lists" sheet + a dropdown
    multi?: boolean; // several values per cell (comma separated) → listed on the "Lists" sheet, no dropdown
    text?: boolean; // keep as text in Excel (phones, IDs, codes like "01")
    width?: number;
};

// Text of one row's cells by column key ("" = empty)
export type RowCells = Record<string, string>;

// A row as stored in the job (row = the Excel row number shown to the user)
export type StoredRow = { row: number; cells: RowCells };

// A problem in one row; column = a column key, null = the whole row (a service rule)
export type RowIssue = { column: string | null; message: string };

// Everything an importer needs while it checks or creates rows
export type ImportContext = {
    companyCode: string;
    companyId: string;
    actor: Actor; // permissions + data scope of the person importing
    tx: Prisma.TransactionClient; // the import's transaction (preview: always rolled back)
};

// Result of parse(): the service's body, or the problems per column
export type ParsedRow<D> = { ok: true; dto: D } | { ok: false; issues: RowIssue[] };

// In-file duplicates: rows with the same values in these columns (case and spaces ignored)
export type UniqueRule = { columns: string[]; label: string };

// One entity's importer (method syntax on purpose: the registry keeps importers of different body types)
export interface Importer<D = unknown> {
    readonly key: ImportEntityKey;
    readonly label: string; // "Staff"
    readonly permission: string; // its create permission ("staff.create")
    readonly module?: string; // sellable module it belongs to ("maintenance"); none = core
    readonly columns: ImportColumn[];
    readonly unique?: UniqueRule[];
    // Dropdown lists for the template, from THIS company's data (building codes in the user's scope, category codes…)
    lists(companyId: string, actor: Actor): Promise<Record<string, string[]>>;
    // Cell text → the service's body; reads only (inside the transaction, so earlier rows count)
    parse(cells: RowCells, ctx: ImportContext): Promise<ParsedRow<D>>;
    // Creates the record with the service's own create; returns a readable code / name for the summary
    create(dto: D, ctx: ImportContext): Promise<string>;
}
