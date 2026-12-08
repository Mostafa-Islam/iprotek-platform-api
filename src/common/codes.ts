/**
 * File: src/common/codes.ts
 * Purpose: Auto-generated record codes per company (EMP-0001, AST-00001).
 *          nextCode()      → the next free code after the highest one in use
 *          withCodeRetry() → runs a create; if two saves picked the same code at the same moment
 *                            (unique index, P2002), it tries ONCE more with a fresh code before
 *                            returning 409 — so a normal double click never shows an error.
 *                            Inside a caller's transaction (bulk import) a clash aborts the whole
 *                            transaction, so there is no retry: 409 at once (retry = false).
 */
import { ConflictException } from "@nestjs/common";
import { isUniqueError } from "./prisma-errors.js";

// Highest number among the existing codes + 1, zero-padded: ("EMP-", 4, ["EMP-0007"]) → "EMP-0008".
// Numbers are compared as numbers, so "EMP-10000" still comes after "EMP-9999".
export function nextCode(prefix: string, digits: number, existing: string[]): string {
    const max = existing.reduce((m, code) => {
        const n = Number(code.slice(prefix.length));
        return Number.isInteger(n) && n > m ? n : m;
    }, 0);
    return prefix + String(max + 1).padStart(digits, "0");
}

// "create" must compute a NEW code each time it runs (read the highest code inside it)
export async function withCodeRetry<T>(
    create: () => Promise<T>,
    message = "Someone saved at the same moment — please try again",
    retry = true,
): Promise<T> {
    try {
        return await create();
    } catch (e) {
        if (!isUniqueError(e)) throw e;
        if (!retry) throw new ConflictException(message);
    }
    // Second (last) try with a fresh code
    try {
        return await create();
    } catch (e) {
        if (isUniqueError(e)) throw new ConflictException(message);
        throw e;
    }
}
