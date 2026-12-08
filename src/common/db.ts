/**
 * File: src/common/db.ts
 * Purpose: Lets a service write either on its own or inside a caller's transaction.
 *          The create methods take an optional `db` (default = the shared PrismaService). Bulk import passes
 *          its transaction, so the import uses the SAME rules as the forms (CLAUDE.md §6.6) and can roll
 *          the whole file back. Nothing else changes for the normal routes.
 */
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";

// The shared client, or the client of a transaction that is already running
export type Db = PrismaService | Prisma.TransactionClient;

// True when "db" is a caller's transaction (not the shared client)
export const isTransaction = (db: Db) => !(db instanceof PrismaService);

// Runs "work" in a transaction: a new one on the shared client, or the caller's one
export function inTransaction<T>(db: Db, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return db instanceof PrismaService ? db.$transaction(work) : work(db);
}
