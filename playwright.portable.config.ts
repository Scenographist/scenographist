import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// The required Chromium shards keep their existing config and test identifiers.
// These projects select three journeys from the same specs and disposable server.
const { launchOptions: _chromiumLaunchOptions, ...use } = base.use ?? {};
const testMatch = [
  '**/experience-first-success.spec.ts',
  '**/review-reopen.spec.ts',
  '**/brief-draft-recovery.spec.ts',
];

export default defineConfig({
  ...base,
  use,
  projects: [
    { name: 'firefox', testMatch, grep: /@portable-browser\b/, use: { browserName: 'firefox' } },
    { name: 'webkit', testMatch, grep: /@portable-browser\b/, use: { browserName: 'webkit' } },
  ],
});
