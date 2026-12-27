import { expect, test } from '@playwright/test';

// #1347: an old browser says so in words. A missing feature stands in for an old version.
test.use({ storageState: { cookies: [], origins: [] } });
const note = 'This browser is too old for Scenographist.';

test('a current browser sees no note', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText(note)).toHaveCount(0);
});

for (const missing of ['structuredClone', 'Object.hasOwn', 'AbortSignal.timeout'])
  test(`a browser without ${missing} is told, on any page`, async ({ page }) => {
    await page.addInitScript((path) => {
      const parts = path.split('.'), last = parts.pop()!;
      const owner = parts.reduce((o, key) => (o as Record<string, unknown>)[key] as object, window as object);
      Object.defineProperty(owner, last, { value: undefined, configurable: true });
    }, missing);
    await page.goto('/studio');
    await expect(page.getByRole('alert').filter({ hasText: note })).toBeVisible();
  });

test('a browser that cannot read the text patterns of the app is told', async ({ page }) => {
  // Safari 16.0 to 16.3: the app stops while loading, so only this note can explain it.
  await page.addInitScript(() => {
    const Real = RegExp;
    window.RegExp = new Proxy(Real, { construct(target, args) {
      if (/\(\?<[!=]/.test(String(args[0]))) throw new SyntaxError('Invalid regular expression: invalid group specifier name');
      return Reflect.construct(target, args);
    } });
  });
  await page.goto('/');
  await expect(page.getByRole('alert').filter({ hasText: note })).toBeVisible();
});

test('a browser that never starts the app still shows the note', async ({ page }) => {
  await page.route((url) => url.pathname.startsWith('/assets/') && url.pathname.endsWith('.js'), (route) => route.abort());
  await page.addInitScript(() => { Object.defineProperty(window, 'structuredClone', { value: undefined }); });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  const alert = page.getByRole('alert').filter({ hasText: note });
  await expect(alert).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('without JavaScript the page says what it needs', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(baseURL!);
  // Playwright's text search leaves noscript out.
  await expect(page.locator('noscript p')).toBeVisible();
  await expect(page.locator('noscript p')).toContainText('needs JavaScript');
  await context.close();
});
