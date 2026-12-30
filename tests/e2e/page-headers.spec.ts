import { expect, test } from '@playwright/test';

// #1266: the pages are static files, so their headers come from client/public/_headers.
test('the app shell, a deep link and a static page carry the security headers, and other sites cannot frame them', async ({ page, request, baseURL }) => {
  for (const path of ['/', '/studio/scene-that-is-not-there', '/tos.html']) {
    const headers = (await request.get(path)).headers();
    expect(headers['content-security-policy'], path).toMatch(/script-src 'self' 'wasm-unsafe-eval';.*frame-ancestors 'self'/);
    expect(headers['content-security-policy'], path).not.toMatch(/'unsafe-eval'|script-src[^;]*'unsafe-inline'/);
    expect([headers['x-frame-options'], headers['x-content-type-options'], headers['referrer-policy']], path).toEqual(['SAMEORIGIN', 'nosniff', 'strict-origin-when-cross-origin']);
    expect(headers['strict-transport-security'], path).toMatch(/^max-age=\d{7,}/);
    // Voice may listen on the app's own pages; other sites in a frame may not.
    expect(headers['permissions-policy'], path).toBe('geolocation=(), camera=(), microphone=(self)');
  }
  // The Worker's own answers keep the microphone off.
  expect((await request.get('/api/health')).headers()['permissions-policy']).toContain('microphone=()');
  // Another site. "localhost" is a different origin from 127.0.0.1.
  const outside = `http://localhost:${new URL(baseURL!).port}/outside`;
  await page.route(outside, (route) => route.fulfill({ contentType: 'text/html', body: `<iframe src="${baseURL}/login"></iframe>` }));
  await page.goto(outside);
  // The browser shows its own error page in the frame instead of ours.
  await expect.poll(() => page.frames()[1]?.url()).toBe('chrome-error://chromewebdata/');
  // The device collector measures the app in a frame on a page of its own origin.
  await page.goto('/api/health');
  await page.evaluate(() => { const frame = document.createElement('iframe'); frame.src = '/login'; document.body.append(frame); });
  await expect(page.frameLocator('iframe').getByRole('button', { name: 'Continue with Email' })).toBeAttached();
});

test('a script written into the page does not run, and the page itself violates nothing', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) violations.push(m.text()); });
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Continue with Email' })).toBeVisible();
  expect(violations).toEqual([]);
  await page.evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'window.injected = true';
    document.body.append(script);
  });
  await expect.poll(() => violations.length).toBeGreaterThan(0);
  expect(await page.evaluate(() => 'injected' in window)).toBe(false);
});
