import { randomBytes } from 'node:crypto';
import { generateVAPIDKeys } from 'web-push';
import { defineConfig } from 'vitest/config';

// Step 44: keys made for this run only. The tests never use the developer's own, and never call Anthropic, Meta or a push service
const vapid = generateVAPIDKeys();
const STEP_44 = {
  NOTIFICATION_JOB: 'off',
  PRIVILEGES_JOB: 'off',
  WHATSAPP_JOB: 'off',
  INTEGRATIONS_KEY: randomBytes(32).toString('base64'),
  ANTHROPIC_API_KEY: '',
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: 'mailto:e2e@iprotek.local',
};

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // e2e only: no PPM timer while the tests run (they call POST /ppm/run themselves),
    // and POST /ppm/run may use "asOf" to jump forward in time; WEATHER=off → the tests never call the internet;
    // RENT_ARREARS_JOB=off: the arrears job never changes a unit block behind a test's back;
    // EMAIL_JOB=off, OWNER_REPORT_JOB=off, NEWSLETTER_JOB=off: the tests send their own emails themselves, always to Mailpit (docker-compose.yml) —
    // these values win over .env, so a test can never reach a real mail server
    env: { PPM_SCHEDULER: 'off', PPM_ALLOW_ASOF: 'true', WEATHER: 'off', RENT_ARREARS_JOB: 'off', EMAIL_JOB: 'off', OWNER_REPORT_JOB: 'off', NEWSLETTER_JOB: 'off', EMAIL_ENABLED: 'on', SMTP_HOST: 'localhost', SMTP_PORT: '1025', SMTP_USER: '', SMTP_PASS: '', SMTP_FROM: 'no-reply@iprotek.local', ...STEP_44 },
    // One file at a time: every e2e file uses the same seeded dev database and some change shared state for a moment
    // (e.g. the photos test switches the "after photo required" work-order setting) — slower, but deterministic.
    // Each test still cleans up ONLY the records it created (by id), never by a name pattern or a time window.
    fileParallelism: false,
  },
});
