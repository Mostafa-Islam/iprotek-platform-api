/**
 * File: src/common/rate-limit.spec.ts
 * Purpose: The sliding window: the limit, the recovery, separate keys, full() counts nothing.
 */
import { RateLimiter } from "./rate-limit.js";

describe("RateLimiter", () => {
    it("allows max hits per window and recovers", () => {
        const l = new RateLimiter(2, 1000);
        expect([l.take("a", 0), l.take("a", 10), l.take("a", 20)]).toEqual([true, true, false]);
        expect(l.take("a", 1005)).toBe(true); // the first one left the window
        expect(l.take("a", 1006)).toBe(false);
    });

    it("keeps keys apart, and full() counts nothing", () => {
        const l = new RateLimiter(1, 1000);
        expect(l.full("a", 0)).toBe(false);
        expect(l.take("a", 0)).toBe(true);
        expect(l.full("a", 1)).toBe(true);
        expect(l.take("b", 1)).toBe(true);
    });
});
