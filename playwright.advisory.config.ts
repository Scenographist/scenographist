import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const visual = 'visual.spec.ts';
export default defineConfig({
  ...base,
  testDir: './tests/advisory',
  projects: [
    {
      name: 'visual-macos-arm64',
      testMatch: visual,
      use: { deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC' },
    },
    { name: 'scene-measurement', testMatch: 'scene-measurement.spec.ts' },
  ],
});
