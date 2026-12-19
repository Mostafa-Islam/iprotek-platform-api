/**
 * File: src/common/rate-limit.ts
 * Purpose: A small counter in memory for public pages (CORE, Step 44): at most `max` hits per key in a sliding window.
 *          ⚠ One API process only — move it to Redis when we run more than one (docs/status.md).
 *          Pure apart from its own map (the clock is passed in) → rate-limit.spec.ts.
 */
export class RateLimiter {
    private readonly hits = new Map<string, number[]>();

    constructor(
        private readonly max: number,
        private readonly windowMs: number,
    ) { }

    // Counts one hit; false = too many (that one isn't counted, so waiting always helps)
    take(key: string, now = Date.now()): boolean {
        if (this.full(key, now)) return false;
        this.hits.get(key)!.push(now);
        return true;
    }

    // Is the limit reached? (counts nothing)
    full(key: string, now = Date.now()): boolean {
        const recent = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
        this.hits.set(key, recent);
        if (this.hits.size > 10_000) this.forgetOld(now);
        return recent.length >= this.max;
    }

    private forgetOld(now: number) {
        for (const [key, times] of this.hits) if (times.every((t) => t <= now - this.windowMs)) this.hits.delete(key);
    }
}
