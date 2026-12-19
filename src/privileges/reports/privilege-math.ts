/**
 * File: src/privileges/reports/privilege-math.ts
 * Purpose: The figures of the Privileges reports (Step 44), pure and unit-tested (privilege-math.spec.ts).
 */
export function countBy<T>(rows: T[], key: (row: T) => string): Map<string, number> {
    const map = new Map<string, number>();
    for (const r of rows) map.set(key(r), (map.get(key(r)) ?? 0) + 1);
    return map;
}

// "2026-11-15" … "2027-01-03" → ["2026-11", "2026-12", "2027-01"]
export function monthsBetween(from: string, to: string): string[] {
    const out: string[] = [];
    let [y, m] = from.split("-").map(Number);
    const last = to.slice(0, 7);
    for (let month = from.slice(0, 7); month <= last; month = `${y}-${String(m).padStart(2, "0")}`) {
        out.push(month);
        if (++m > 12) {
            m = 1;
            y++;
        }
    }
    return out;
}

// One line per name with a column per month and the total, most used first
export function perMonth(rows: { name: string; month: string }[], months: string[]): Record<string, string | number>[] {
    const names = [...countBy(rows, (r) => r.name)].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return names.map(([name, total]) => ({ name, ...Object.fromEntries(months.map((m) => [m, rows.filter((r) => r.name === name && r.month === m).length])), total }));
}

// Percent of the MARKED seats; null = nobody was marked
export const attendanceRate = (attended: number, missed: number): number | null => (attended + missed === 0 ? null : Math.round((attended / (attended + missed)) * 1000) / 10);
