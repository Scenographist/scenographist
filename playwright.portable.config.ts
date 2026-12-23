import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// The required Chromium shards keep their existing config and test identifiers.
// Use the same allowlist and disposable server for the three browser engines.
const { launchOptions, ...use } = base.use ?? {};
const testMatch = [
  '**/experience-first-success.spec.ts',
  '**/review-reopen.spec.ts',
  '**/brief-draft-recovery.spec.ts',
  '**/review-expiry.spec.ts',
];
const grep = /@portable-browser\b/;

export default defineConfig({
  ...base,
  use,
  projects: [
    { name: 'chromium', testMatch, grep, use: { browserName: 'chromium', launchOptions } },
    { name: 'firefox', testMatch, grep, use: { browserName: 'firefox' } },
    { name: 'webkit', testMatch, grep, use: { browserName: 'webkit' } },
  ],
});
