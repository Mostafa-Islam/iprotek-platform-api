/**
 * File: src/ratings/rating-rules.spec.ts
 * Purpose: Checks the rating window, who may rate, once only, the averages, and which modules can be rated. Run: npm test
 */
import { RatingRegistry, type RatingJobs } from "./rating-registry.js";
import { averageOf, averages, isLow, ratingProblem } from "./rating-rules.js";

const DONE = new Date("2026-12-01T10:00:00Z");
const job = { doneAt: DONE, residentId: "r1", rated: false };

describe("ratingProblem", () => {
    it("lets the requester rate a done job until day 14, to the second", () => {
        expect(ratingProblem(job, "r1", new Date("2026-12-01T10:00:01Z"))).toBeNull();
        expect(ratingProblem(job, "r1", new Date("2026-12-15T10:00:00Z"))).toBeNull();
        expect(ratingProblem(job, "r1", new Date("2026-12-15T10:00:01Z"))?.status).toBe(409);
    });

    it("refuses another resident, also for a job without a resident", () => {
        expect(ratingProblem(job, "r2", DONE)?.status).toBe(403);
        expect(ratingProblem({ ...job, residentId: null }, "r1", DONE)?.status).toBe(403);
    });

    it("refuses a second rating and a job that isn't done", () => {
        expect(ratingProblem({ ...job, rated: true }, "r1", DONE)?.message).toContain("already rated");
        expect(ratingProblem({ ...job, doneAt: null }, "r1", DONE)?.message).toContain("when it is done");
    });
});

describe("averages", () => {
    it("calls 1 and 2 stars low", () => {
        expect([1, 2, 3, 4, 5].map(isLow)).toEqual([true, true, false, false, false]);
    });

    it("has no average without ratings", () => {
        expect(averageOf([])).toBeNull();
        expect(averageOf([5, 4, 4])).toBe(4.3);
    });

    it("counts a job for each of its technicians and skips rows without a key", () => {
        const rows = [
            { stars: 5, staff: [{ id: "a", name: "Ana" }, { id: "b", name: "Bo" }] },
            { stars: 2, staff: [{ id: "b", name: "Bo" }] },
            { stars: 1, staff: [] },
        ];
        expect(averages(rows, (r) => r.staff)).toEqual([
            { id: "a", name: "Ana", count: 1, average: 5, low: 0 },
            { id: "b", name: "Bo", count: 2, average: 3.5, low: 1 },
        ]);
    });
});

describe("RatingRegistry", () => {
    const jobs = (source: "WORK_ORDER" | "SERVICE_REQUEST", module: string): RatingJobs => ({ source, module, find: async () => null, doneSince: async () => [] });

    it("gives only the jobs of the company's modules: services alone can be rated without maintenance", () => {
        const registry = new RatingRegistry();
        registry.register(jobs("WORK_ORDER", "maintenance"));
        registry.register(jobs("SERVICE_REQUEST", "services"));
        expect(registry.forModules(["services"]).map((s) => s.source)).toEqual(["SERVICE_REQUEST"]);
        expect(registry.forModules(["maintenance", "services"])).toHaveLength(2);
        expect(registry.forModules([])).toEqual([]);
    });
});
