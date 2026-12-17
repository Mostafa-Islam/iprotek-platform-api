/**
 * File: src/ratings/rating-rules.ts
 * Purpose: THE rating rules (CORE, Step 43, #21), pure and unit-tested (rating-rules.spec.ts):
 *          - ratingProblem: only the resident who asked for the job, only when it is done, once, within 14 days after it was done
 *          - isLow: 1–2 stars = a low rating: the office must handle it
 *          - averages: number of ratings, average with one decimal, low ones — per technician, vendor, category, service.
 *            A job done by two technicians counts for both of them, and once in the total
 */
export const RATING_WINDOW_DAYS = 14;
export const LOW_STARS = 2;

const DAY_MS = 86_400_000;

export const isLow = (stars: number) => stars <= LOW_STARS;

// The last moment to rate a job done at "doneAt"
export const ratingDeadline = (doneAt: Date) => new Date(doneAt.getTime() + RATING_WINDOW_DAYS * DAY_MS);

// First reason why this resident can't rate the job, or null
export function ratingProblem(job: { doneAt: Date | null; residentId: string | null; rated: boolean }, residentId: string, now: Date): { status: 403 | 409; message: string } | null {
    if (!job.residentId || job.residentId !== residentId) return { status: 403, message: "Only the person who asked for it can rate it" };
    if (job.rated) return { status: 409, message: "You already rated this — thank you" };
    if (!job.doneAt) return { status: 409, message: "You can rate it when it is done" };
    if (now > ratingDeadline(job.doneAt)) return { status: 409, message: `Ratings are open for ${RATING_WINDOW_DAYS} days after the job is done` };
    return null;
}

// ---------- Averages (report, staff and vendor lists) ----------

export type Average = { id: string | null; name: string; count: number; average: number; low: number };

const oneDecimal = (n: number) => Math.round(n * 10) / 10;

export const averageOf = (stars: number[]): number | null => (stars.length ? oneDecimal(stars.reduce((a, b) => a + b, 0) / stars.length) : null);

// Groups by the keys of each rating (none → not counted in this table); best average first, then the most rated
export function averages<T extends { stars: number }>(rows: T[], keysOf: (row: T) => { id: string | null; name: string }[]): Average[] {
    const groups = new Map<string, { id: string | null; name: string; stars: number[] }>();
    for (const row of rows) {
        for (const key of keysOf(row)) {
            const k = key.id ?? `name:${key.name}`;
            const group = groups.get(k) ?? { ...key, stars: [] };
            group.stars.push(row.stars);
            groups.set(k, group);
        }
    }
    return [...groups.values()]
        .map((g) => ({ id: g.id, name: g.name, count: g.stars.length, average: averageOf(g.stars)!, low: g.stars.filter(isLow).length }))
        .sort((a, b) => b.average - a.average || b.count - a.count || a.name.localeCompare(b.name));
}
