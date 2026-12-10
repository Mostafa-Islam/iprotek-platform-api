import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // e2e only: no PPM timer while the tests run (they call POST /ppm/run themselves),
    // and POST /ppm/run may use "asOf" to jump forward in time; WEATHER=off → the tests never call the internet
    env: { PPM_SCHEDULER: 'off', PPM_ALLOW_ASOF: 'true', WEATHER: 'off' },
  },
});
