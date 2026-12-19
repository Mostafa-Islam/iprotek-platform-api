/**
 * File: src/common/db.spec.ts
 * Purpose: inTransaction() must open a transaction on the shared client and must not open one inside a caller's. Uses REAL Prisma clients
 *          (never connected): a fake object can't show how Prisma's proxy behaves.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "../generated/prisma/client.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import { inTransaction, isTransaction } from "./db.js";

// The shared client; $transaction is replaced, so no database is needed
function clients() {
    const shared = new PrismaClient({ adapter: new PrismaPg({ connectionString: "postgresql://nobody@localhost:1/none" }) }) as PrismaService;
    // What $transaction gives its callback, made by Prisma's own function
    const tx = (shared as unknown as { _createItxClient(t: object, scope: string, state: object): Prisma.TransactionClient })._createItxClient({ id: "test" }, "test", {});
    const open = vi.fn((work: (t: Prisma.TransactionClient) => Promise<unknown>) => work(tx));
    Object.defineProperty(shared, "$transaction", { value: open });
    return { shared, tx, open };
}

describe("inTransaction", () => {
    it("opens a transaction on the shared client", async () => {
        const { shared, tx, open } = clients();
        expect(isTransaction(shared)).toBe(false);
        expect(await inTransaction(shared, (given) => Promise.resolve(given === tx))).toBe(true);
        expect(open).toHaveBeenCalledTimes(1);
    });

    it("uses the caller's transaction as it is", async () => {
        const { tx, open } = clients();
        expect(isTransaction(tx)).toBe(true);
        expect(await inTransaction(tx, (given) => Promise.resolve(given === tx))).toBe(true);
        expect(open).not.toHaveBeenCalled();
    });
});
