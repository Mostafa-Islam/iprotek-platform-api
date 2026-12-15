import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // e2e only: no PPM timer while the tests run (they call POST /ppm/run themselves),
    // and POST /ppm/run may use "asOf" to jump forward in time; WEATHER=off → the tests never call the internet;
    // RENT_ARREARS_JOB=off: the arrears job never changes a unit block behind a test's back
    env: { PPM_SCHEDULER: 'off', PPM_ALLOW_ASOF: 'true', WEATHER: 'off', RENT_ARREARS_JOB: 'off' },
    // One file at a time: every e2e file uses the same seeded dev database and some change shared state for a moment
    // (e.g. the photos test switches the "after photo required" work-order setting) — slower, but deterministic.
    // Each test still cleans up ONLY the records it created (by id), never by a name pattern or a time window.
    fileParallelism: false,
  },
});
