/**
 * File: src/import/import-engine.ts
 * Purpose: Runs the rows of a file through an importer, in file order, inside the caller's transaction.
 *          rehearseRows() (preview): every row is tried for real; each create runs inside a SAVEPOINT, so a
 *            failing row is undone on its own and the next row still works. The caller rolls the whole
 *            transaction back at the end → nothing is saved, but every rule was checked exactly as on import
 *            (an owner earlier in the file counts for a member later; duplicates against the database too).
 *          commitRows() (import): the rows not skipped; the first problem throws ImportRowError → the caller's
 *            transaction is rolled back → all or nothing.
 *          Savepoints use raw SQL with ONE fixed name (Prisma has no savepoint API) — never user input.
 */
import { HttpException } from "@nestjs/common";
import { Prisma } from "../generated/prisma/client.js";
import type { ImportContext, Importer, RowIssue, StoredRow } from "./import.types.js";
import { findDuplicates, requiredIssues } from "./row-helpers.js";

// Fixed savepoint name (re-used for every row: each one is released or rolled back before the next)
const SAVEPOINT = "import_row";

// What happened to one row in the preview. No codes on purpose: codes made by the rehearsal can differ
// from the final ones (others may save in between) → the review shows "Assigned on import".
export type RowOutcome = { row: number; issues: RowIssue[] };

// A row that fails while importing → the whole import is undone (409)
export class ImportRowError extends Error {
    constructor(readonly row: number, readonly reason: string) {
        super(`Row ${row}: ${reason} — nothing was imported. The data changed since the preview: upload the file again.`);
    }
}

// The user-facing message of a service error (Nest exceptions carry a string or a list)
export function messageOf(e: HttpException): string {
    const body = e.getResponse();
    if (typeof body === "string") return body;
    const message = (body as { message?: unknown }).message;
    if (Array.isArray(message)) return message.join("; ");
    return typeof message === "string" ? message : e.message;
}

// A failure that belongs to the row (service rule or a database rule) → its message; anything else → null
function rowProblem(e: unknown): string | null {
    if (e instanceof HttpException) return messageOf(e);
    if (e instanceof Prisma.PrismaClientKnownRequestError) return `This row could not be saved (database rule ${e.code})`;
    return null;
}

// Checks of one row before any write: required cells, duplicates in the file and the importer's parse —
// all of them, so the user sees every problem of the row at once ("Required" wins over other messages
// for the same column)
async function check(importer: Importer, row: StoredRow, duplicates: Map<number, RowIssue[]>, ctx: ImportContext) {
    const issues = [...requiredIssues(importer.columns, row.cells), ...(duplicates.get(row.row) ?? [])];
    const parsed = await importer.parse(row.cells, ctx);
    if (!issues.length) return parsed;
    // Other columns' problems from parse (whole-row ones are only "can't read" fallbacks here)
    const flagged = new Set(issues.map((i) => i.column));
    const more = parsed.ok ? [] : parsed.issues.filter((i) => i.column !== null && !flagged.has(i.column));
    return { ok: false as const, issues: [...issues, ...more] };
}

// Preview: every row, each create inside a savepoint
export async function rehearseRows(importer: Importer, rows: StoredRow[], ctx: ImportContext): Promise<RowOutcome[]> {
    const duplicates = findDuplicates(rows, importer.unique);
    const outcomes: RowOutcome[] = [];

    for (const row of rows) {
        const parsed = await check(importer, row, duplicates, ctx);
        if (!parsed.ok) {
            outcomes.push({ row: row.row, issues: parsed.issues });
            continue;
        }

        await ctx.tx.$executeRawUnsafe(`SAVEPOINT ${SAVEPOINT}`);
        try {
            await importer.create(parsed.dto, ctx);
            await ctx.tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
            outcomes.push({ row: row.row, issues: [] });
        } catch (e) {
            // Undo only this row (the transaction can go on after this)
            await ctx.tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`);
            const message = rowProblem(e);
            if (message === null) throw e; // a real bug / lost connection → 500, nothing kept
            outcomes.push({ row: row.row, issues: [{ column: null, message }] });
        }
    }
    return outcomes;
}

// Import: the rows not skipped; returns the codes created. First problem → ImportRowError.
export async function commitRows(importer: Importer, rows: StoredRow[], ctx: ImportContext, skip: Set<number>): Promise<string[]> {
    const duplicates = findDuplicates(rows, importer.unique);
    const codes: string[] = [];

    for (const row of rows) {
        if (skip.has(row.row)) continue;
        const parsed = await check(importer, row, duplicates, ctx);
        if (!parsed.ok) throw new ImportRowError(row.row, parsed.issues.map((i) => i.message).join("; "));
        try {
            codes.push(await importer.create(parsed.dto, ctx));
        } catch (e) {
            const message = rowProblem(e);
            if (message === null) throw e;
            throw new ImportRowError(row.row, message);
        }
    }
    return codes;
}
