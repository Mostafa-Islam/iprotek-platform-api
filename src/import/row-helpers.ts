/**
 * File: src/import/row-helpers.ts
 * Purpose: Pure helpers that turn the text of Excel cells into the values the services expect
 *          (numbers, dates, yes / no, lists, phones, options), plus the checks done on the whole file
 *          (empty rows, the unchanged example row, required cells, duplicates inside the file) and
 *          zod issues → columns. No database here → unit-tested in row-helpers.spec.ts.
 */
import type { z } from "zod";
import type { ImportColumn, RowCells, RowIssue, StoredRow, UniqueRule } from "./import.types.js";

// ID types (same list as the front end config/qatar.ts)
export const ID_TYPES = ["QID", "Passport", "Employee ID", "Work Permit", "Driving License", "Other"] as const;

// A valid-looking id, used only so the schema still checks the other columns when a code was not found
// (that problem is already listed); never saved
export const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";

// "Plant Room" → "plant-room" (common-area types are stored like that)
export const slug = (text: string) =>
    text
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");

// Compare values without case / extra spaces
export const sameText = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");

// "a, b ,, c" → ["a", "b", "c"] (no empties, no repeats)
export const splitList = (text: string) => [...new Set(text.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean))];

// "1,234.50" → 1234.5; not a number → null
export function parseNumber(text: string): number | null {
    const clean = text.replace(/,/g, "").replace(/\s/g, "");
    if (!/^-?\d+(\.\d+)?$/.test(clean)) return null;
    return Number(clean);
}

// "2026-03-01", "1/3/2026", "01-03-2026" (day first, Qatar style) → "2026-03-01"; not a real date → null
export function parseDate(text: string): string | null {
    const t = text.trim();
    let y: number, m: number, d: number;
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
    const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
    if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    else if (dmy) [y, m, d] = [Number(dmy[3]), Number(dmy[2]), Number(dmy[1])];
    else return null;
    // Real calendar day? (31/02 → no)
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Yes / No → boolean; anything else → null
export function parseYesNo(text: string): boolean | null {
    const t = text.trim().toLowerCase();
    if (["yes", "y", "true", "1"].includes(t)) return true;
    if (["no", "n", "false", "0"].includes(t)) return false;
    return null;
}

// Phones are stored like the forms join them: "+974 55123456". No "+" → a Qatar number.
export function normalizePhone(text: string): string {
    const t = text.trim();
    if (!t.startsWith("+")) return `+974 ${t.replace(/\D/g, "")}`;
    const spaced = /^(\+\d{1,4})[\s-]+(.*)$/.exec(t);
    if (spaced) return `${spaced[1]} ${spaced[2].replace(/\D/g, "")}`;
    if (t.startsWith("+974")) return `+974 ${t.slice(4).replace(/\D/g, "")}`;
    return t;
}

// A choice written as its label or its value ("Unit Owner" or "owner") → the value
export type Option<T extends string> = { value: T; label: string };
export function pickOption<T extends string>(text: string, options: readonly Option<T>[]): T | null {
    return options.find((o) => sameText(o.label, text) || sameText(o.value, text))?.value ?? null;
}

// Reads one row's cells and collects the problems per column, so parse() can report them all at once
export class RowReader {
    readonly issues: RowIssue[] = [];

    constructor(private readonly cells: RowCells) { }

    // A problem in a column (null = the whole row)
    add(column: string | null, message: string) {
        this.issues.push({ column, message });
    }

    // Text, or null when empty
    text(key: string): string | null {
        const value = (this.cells[key] ?? "").trim();
        return value === "" ? null : value;
    }

    // Number, or null when empty / wrong (wrong → issue)
    number(key: string): number | null {
        const value = this.text(key);
        if (value === null) return null;
        const n = parseNumber(value);
        if (n === null) this.add(key, `"${value}" is not a number`);
        return n;
    }

    // "YYYY-MM-DD", or null when empty / wrong (wrong → issue)
    date(key: string): string | null {
        const value = this.text(key);
        if (value === null) return null;
        const d = parseDate(value);
        if (d === null) this.add(key, `"${value}" is not a date — use YYYY-MM-DD (e.g. 2026-03-01)`);
        return d;
    }

    // Yes / No; empty → fallback
    yesNo(key: string, fallback: boolean): boolean {
        const value = this.text(key);
        if (value === null) return fallback;
        const b = parseYesNo(value);
        if (b === null) this.add(key, `Use Yes or No (not "${value}")`);
        return b ?? fallback;
    }

    // Comma separated list (empty → [])
    list(key: string): string[] {
        return splitList(this.text(key) ?? "");
    }

    // One of the options (label or value); empty → fallback; wrong → issue listing the labels
    option<T extends string>(key: string, options: readonly Option<T>[], fallback: T | null = null): T | null {
        const value = this.text(key);
        if (value === null) return fallback;
        const picked = pickOption(value, options);
        if (picked === null) this.add(key, `"${value}" is not allowed — use one of: ${options.map((o) => o.label).join(", ")}`);
        return picked;
    }

    // Phone as the forms store it ("+974 55123456"), or null when empty. Same rule as the person forms
    // (front end config/qatar.ts): +974 = 8 digits, other countries 7 to 12 digits.
    phone(key: string): string | null {
        const value = this.text(key);
        if (value === null) return null;
        const phone = normalizePhone(value);
        const [code, digits = ""] = phone.split(" ");
        if (code === "+974" && digits.length !== 8) this.add(key, "Qatar numbers have 8 digits");
        else if (!/^\d{7,12}$/.test(digits)) this.add(key, "Write the phone as +974 55123456 (country code, space, 7 to 12 digits)");
        return phone;
    }

    // ID type + number: a known type, and both or neither (same rule as the person forms)
    idFields(typeKey: string, numberKey: string): { idType: string | null; idNumber: string | null } {
        const idType = this.option(typeKey, ID_TYPES.map((t) => ({ value: t, label: t })));
        const idNumber = this.text(numberKey);
        if (this.text(typeKey) && !idNumber) this.add(numberKey, "Enter the ID number");
        if (!this.text(typeKey) && idNumber) this.add(typeKey, "Select the ID type");
        return { idType, idNumber };
    }

    // Result for parse(): the body when there were no problems
    result<D>(dto: D): { ok: true; dto: D } | { ok: false; issues: RowIssue[] } {
        return this.issues.length ? { ok: false, issues: this.issues } : { ok: true, dto };
    }

    // Result for parse() when a value is missing (its problem was already added)
    failed(): { ok: false; issues: RowIssue[] } {
        return { ok: false, issues: this.issues.length ? this.issues : [{ column: null, message: "This row can't be read" }] };
    }
}

// ---------- Whole-file checks ----------

// Every cell empty → the row is skipped (Excel often keeps formatted empty rows)
export const isBlankRow = (cells: RowCells) => Object.values(cells).every((v) => v.trim() === "");

// The template's example row left as it is → skipped
export const isExampleRow = (cells: RowCells, columns: ImportColumn[]) =>
    columns.every((c) => (cells[c.key] ?? "").trim() === c.example.trim());

// Required cells that are empty
export function requiredIssues(columns: ImportColumn[], cells: RowCells): RowIssue[] {
    return columns.filter((c) => c.required && !(cells[c.key] ?? "").trim()).map((c) => ({ column: c.key, message: "Required" }));
}

// Rows repeating an earlier row's values (case / spaces ignored, empty values skipped) → issue on the later row:
// "Same email as row 4"
export function findDuplicates(rows: StoredRow[], rules: UniqueRule[] = []): Map<number, RowIssue[]> {
    const found = new Map<number, RowIssue[]>();
    for (const rule of rules) {
        const firstRow = new Map<string, number>();
        for (const { row, cells } of rows) {
            const parts = rule.columns.map((c) => (cells[c] ?? "").trim().toLowerCase().replace(/\s+/g, " "));
            if (parts.some((p) => p === "")) continue;
            const key = parts.join("\u0000");
            const first = firstRow.get(key);
            if (first === undefined) {
                firstRow.set(key, row);
                continue;
            }
            const issue = { column: rule.columns[rule.columns.length - 1], message: `Same ${rule.label} as row ${first}` };
            found.set(row, [...(found.get(row) ?? []), issue]);
        }
    }
    return found;
}

// zod issues → column issues. fields maps a body field to its column ("unitId" → "unitNumber");
// a field with no column → the whole row.
export function zodIssues(error: z.ZodError, columnKeys: string[], fields: Record<string, string> = {}): RowIssue[] {
    return error.issues.map((issue) => {
        const field = String(issue.path[0] ?? "");
        const column = fields[field] ?? (columnKeys.includes(field) ? field : null);
        return { column, message: friendly(issue) };
    });
}

// zod's default size messages ("Too small: expected string to have >=2 characters") in plain words;
// custom messages from the schemas ("QID must be 11 digits") stay as they are
function friendly(issue: z.ZodError["issues"][number]): string {
    const isDefault = /^Too (small|big)/.test(issue.message);
    if (!isDefault) return issue.message;
    if (issue.code === "too_small") return issue.origin === "string" ? `At least ${issue.minimum} characters` : `At least ${issue.minimum}`;
    if (issue.code === "too_big") return issue.origin === "string" ? `At most ${issue.maximum} characters` : `At most ${issue.maximum}`;
    return issue.message;
}
