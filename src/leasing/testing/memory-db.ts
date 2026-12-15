/**
 * File: src/leasing/testing/memory-db.ts
 * Purpose: A tiny in-memory database for the unit tests of the leasing money flows (rent-money.spec.ts, owner-billing.spec.ts):
 *          tables with the few Prisma calls the services use. Test code only — not part of the build (tsconfig.build.json).
 *          Filters on relations (company, contract: { is: … }, units: { some: … }) match everything.
 */
import { vi } from "vitest";

export type Row = Record<string, unknown> & { id: string };
const value = (v: unknown) => (v instanceof Date ? v.getTime() : v);

// Only what the services use
function matches(row: Row, where: Record<string, unknown> = {}): boolean {
    return Object.entries(where).every(([key, w]) => {
        if (key === "AND") return (w as Record<string, unknown>[]).every((x) => matches(row, x));
        if (key === "OR") return (w as Record<string, unknown>[]).some((x) => matches(row, x));
        if (w === undefined) return true;
        if (w === null || typeof w !== "object" || w instanceof Date) return value(row[key] ?? null) === value(w);
        if (!(key in row) || "is" in w || "code" in w) return true;
        const v = value(row[key]) as number;
        return Object.entries(w).every(([op, x]) => {
            const t = value(x) as number;
            if (op === "in") return (x as unknown[]).includes(row[key]);
            if (op === "equals") return String(row[key]).toLowerCase() === String(x).toLowerCase();
            if (op === "startsWith") return String(row[key]).startsWith(String(x));
            if (op === "gt") return v > t;
            if (op === "gte") return v >= t;
            if (op === "lt") return v < t;
            if (op === "lte") return v <= t;
            return true; // "mode"
        });
    });
}

export function memoryDb() {
    let serial = 0;
    const log: string[] = []; // writes + locks, in order

    function table(name: string, defaults: Record<string, unknown> = {}, hydrate: (r: Row) => Record<string, unknown> = () => ({})) {
        const rows: Row[] = [];
        const out = (r: Row | undefined) => (r ? { ...r, ...hydrate(r) } : null);
        const list = (a: { where?: Record<string, unknown>; orderBy?: unknown } = {}) => {
            const found = rows.filter((r) => matches(r, a.where));
            const order = [a.orderBy].flat()[0] as Record<string, "asc" | "desc"> | undefined;
            if (order) {
                const [key, dir] = Object.entries(order)[0];
                found.sort((x, y) => ((value(x[key]) as number) < (value(y[key]) as number) ? -1 : 1) * (dir === "asc" ? 1 : -1));
            }
            return found;
        };
        const apply = (r: Row, data: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(data)) {
                if (v === undefined) continue;
                r[k] = v !== null && typeof v === "object" && "increment" in v ? (r[k] as number) + (v as { increment: number }).increment : v;
            }
            r.updatedAt = new Date(++serial);
        };
        const add = (data: Record<string, unknown>) => {
            const row = { ...defaults, ...data, id: (data.id as string) ?? `${name}-${++serial}`, createdAt: new Date(++serial), updatedAt: new Date(serial) } as Row;
            rows.push(row);
            log.push(`${name}.create`);
            return row;
        };
        return {
            rows,
            findMany: async (a?: { where?: Record<string, unknown>; orderBy?: unknown }) => list(a).map(out),
            findFirst: async (a?: { where?: Record<string, unknown>; orderBy?: unknown }) => out(list(a)[0]),
            findUnique: async (a: { where: Record<string, unknown> }) => out(list(a)[0]),
            findUniqueOrThrow: async (a: { where: Record<string, unknown> }) => {
                const r = out(list(a)[0]);
                if (!r) throw new Error(`${name} not found`);
                return r;
            },
            count: async (a?: { where?: Record<string, unknown> }) => list(a).length,
            create: async ({ data }: { data: Record<string, unknown> }) => out(add(data)),
            createMany: async ({ data }: { data: Record<string, unknown>[] }) => ({ count: data.map(add).length }),
            update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                const r = list({ where })[0];
                apply(r, data);
                log.push(`${name}.update`);
                return out(r);
            },
            deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
                const found = list({ where });
                for (const r of found) rows.splice(rows.indexOf(r), 1);
                return { count: found.length };
            },
            updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                const found = list({ where });
                for (const r of found) apply(r, data);
                if (found.length) log.push(`${name}.update`);
                return { count: found.length };
            },
        };
    }

    // The calls every fake needs: row locks are only logged; a transaction runs on the same tables (nothing is rolled back,
    // so the tests that expect an error check the message only)
    const base = (self: () => unknown) => ({
        $queryRaw: async () => (log.push("lock"), []),
        $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(self()),
    });

    return { table, log, base, audit: { log: vi.fn(async (..._args: unknown[]) => undefined) } };
}
