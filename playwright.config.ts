import { defineConfig } from '@playwright/test';
const port = Number(process.env.SCENOGRAPHIST_E2E_PORT ?? 4180);
if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new Error('SCENOGRAPHIST_E2E_PORT must be an integer from 1024 to 65534');

export default defineConfig({
  testDir: './tests/e2e',
  // #478: the packet's40-minute cases have a separate50-minute CI lane.
  testIgnore: ['**/device-packet.spec.ts'],
  workers: 1,
  reporter: [['list'], ['json', { outputFile: 'test-results/results.json' }]],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1440, height: 1000 },
    // #5: Studio opens in Guided for a browser with no stored choice. These
    // specs exercise the expert workspace, so the browser starts with that
    // stored choice; studio-guided.spec.ts opts into a fresh browser instead.
    storageState: { cookies: [], origins: [{ origin: `http://127.0.0.1:${port}`, localStorage: [{ name: 'scenographist.studio-workspace', value: 'advanced' }] }] },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
      args: ['--enable-unsafe-swiftshader'],
    },
  },
  webServer: [{
    command: 'npm run build && node scripts/e2e-server.mjs',
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  }, {
    command: `npx vite --host 127.0.0.1 --port ${port + 1} --strictPort`,
    url: `http://127.0.0.1:${port + 1}/dev/gallery`,
    reuseExistingServer: false,
    timeout: 30_000,
  }],
});
