/**
 * File: src/common/db.ts
 * Purpose: Lets a service write either on its own or inside a caller's transaction.
 *          The create methods take an optional `db` (default = the shared PrismaService). Bulk import passes
 *          its transaction, so the import uses the SAME rules as the forms (CLAUDE.md §6.6) and can roll
 *          the whole file back. Nothing else changes for the normal routes.
 *          ⚠ Never use "instanceof PrismaService" here: Prisma's client is a proxy that hides its class, so it is always false and the
 *          work would run WITHOUT a transaction. Only the shared client can connect; "$transaction" exists on both (db.spec.ts).
 */
import type { Prisma } from "../generated/prisma/client.js";
import type { PrismaService } from "../prisma/prisma.service.js";

// The shared client, or the client of a transaction that is already running
export type Db = PrismaService | Prisma.TransactionClient;

const isShared = (db: Db): db is PrismaService => typeof (db as Partial<PrismaService>).$connect === "function";

// True when "db" is a caller's transaction (not the shared client)
export const isTransaction = (db: Db) => !isShared(db);

// Runs "work" in a transaction: a new one on the shared client, or the caller's one
export function inTransaction<T>(db: Db, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return isShared(db) ? db.$transaction(work) : work(db);
}
