/**
 * File: src/leasing/rent/reports/rent-report-math.ts
 * Purpose: THE numbers of the rent reports (Step 39), pure and unit-tested (rent-report-math.spec.ts):
 *          - billed = installments DUE in the period (amount − waived; cancelled ones don't count; "settled before the system"
 *            ones are waived, so 0) · outstanding = what is still open on them today
 *          - collected = payments RECEIVED in the period (not voided); rent taken from deposits is shown apart (it isn't new
 *            money) — so collected can be more than billed (old arrears, rent paid ahead)
 *          - aging: the open balance per bucket, per tenant (arrears-rules.ts decides what is overdue)
 */
import { AGING_BUCKETS, balanceCents, type AgingBucket } from "../arrears-rules.js";
import { fromCents, toCents } from "../money.js";

type Amount = number | { toString(): string };
export type BilledRow = { dueDate: string; building: string; amount: Amount; paidAmount: Amount; waivedAmount: Amount; status: string };
export type CollectedRow = { receivedOn: string; building: string; amount: Amount; method: string };

export type CollectionLine = { label: string; billed: number; collected: number; fromDeposits: number; outstanding: number };

// One line per label (a month or a building), sorted by label
export function collectionBy(billed: BilledRow[], collected: CollectedRow[], label: (r: { date: string; building: string }) => string): CollectionLine[] {
    const lines = new Map<string, { billed: number; collected: number; fromDeposits: number; outstanding: number }>();
    const line = (key: string) => {
        const l = lines.get(key) ?? { billed: 0, collected: 0, fromDeposits: 0, outstanding: 0 };
        lines.set(key, l);
        return l;
    };
    for (const i of billed) {
        if (i.status === "CANCELLED") continue;
        const l = line(label({ date: i.dueDate, building: i.building }));
        l.billed += toCents(i.amount) - toCents(i.waivedAmount);
        l.outstanding += balanceCents(i);
    }
    for (const p of collected) {
        const l = line(label({ date: p.receivedOn, building: p.building }));
        if (p.method === "DEPOSIT") l.fromDeposits += toCents(p.amount);
        else l.collected += toCents(p.amount);
    }
    return [...lines.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, l]) => ({ label: key, billed: fromCents(l.billed), collected: fromCents(l.collected), fromDeposits: fromCents(l.fromDeposits), outstanding: fromCents(l.outstanding) }));
}

export function collectionTotals(lines: CollectionLine[]): Omit<CollectionLine, "label"> & { rate: number | null } {
    const sum = (key: "billed" | "collected" | "fromDeposits" | "outstanding") => lines.reduce((a, l) => a + toCents(l[key]), 0);
    const billed = sum("billed");
    const outstanding = sum("outstanding");
    // Paid share of what was billed in the period (not collected ÷ billed: payments may be for other periods)
    const rate = billed ? Math.round(((billed - outstanding) / billed) * 1000) / 10 : null;
    return { billed: fromCents(billed), collected: fromCents(sum("collected")), fromDeposits: fromCents(sum("fromDeposits")), outstanding: fromCents(outstanding), rate };
}

// ---------- Arrears aging ----------

export type OverdueRow = { contractId: string; contract: string; tenant: string; unit: string; building: string; balance: number; daysLate: number; bucket: AgingBucket };
export type AgingLine = Omit<OverdueRow, "balance" | "bucket" | "daysLate"> & Record<AgingBucket, number> & { total: number; oldestDays: number };

// One line per lease, biggest debt first
export function agingByLease(rows: OverdueRow[]): AgingLine[] {
    const lines = new Map<string, { row: OverdueRow; cents: Record<AgingBucket, number>; oldest: number }>();
    for (const r of rows) {
        const l = lines.get(r.contractId) ?? { row: r, cents: { "0-30": 0, "31-60": 0, "61-90": 0, "over-90": 0 }, oldest: 0 };
        l.cents[r.bucket] += toCents(r.balance);
        l.oldest = Math.max(l.oldest, r.daysLate);
        lines.set(r.contractId, l);
    }
    return [...lines.values()]
        .map(({ row, cents, oldest }) => ({
            contractId: row.contractId,
            contract: row.contract,
            tenant: row.tenant,
            unit: row.unit,
            building: row.building,
            "0-30": fromCents(cents["0-30"]),
            "31-60": fromCents(cents["31-60"]),
            "61-90": fromCents(cents["61-90"]),
            "over-90": fromCents(cents["over-90"]),
            total: fromCents(AGING_BUCKETS.reduce((a, b) => a + cents[b], 0)),
            oldestDays: oldest,
        }))
        .sort((a, b) => b.total - a.total || a.contract.localeCompare(b.contract));
}
