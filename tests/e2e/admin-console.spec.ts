import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';
import { holdCredits, holdEndedJob, seedOperator } from './admin-fixture';

// #129: the server decides access to the operations console. An ordinary
// registered user is refused (401/403, or 404 where the admin routes are not
// deployed) and the console shows the denied state with no data.
test('an ordinary registered user opening /admin sees the access-denied state', async ({ context, page }) => {
  await fixtureOwner(context, 'admin-console-denied');
  const adminResponses: { path: string; status: number }[] = [];
  page.on('response', response => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith('/api/admin/')) adminResponses.push({ path: pathname, status: response.status() });
  });

  await page.goto('/admin');
  await expect(page.getByRole('heading', { level: 1, name: 'Operations' })).toBeVisible();
  const denied = page.getByRole('alert').filter({ hasText: 'You do not have operator access' });
  await expect(denied).toBeVisible();

  // No admin data, no console navigation, nothing to retry, no sidebar link.
  await expect(page.getByTestId('admin-sections')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Operations views' })).toHaveCount(0);
  await expect(page.getByTestId('admin-page').getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('admin-page').getByRole('table')).toHaveCount(0);
  await expect(page.getByTestId('link-operations')).toHaveCount(0);

  // Exactly one admin request was made and the server refused it.
  expect(adminResponses).toHaveLength(1);
  expect(adminResponses[0].path).toBe('/api/admin/overview');
  expect([401, 403, 404]).toContain(adminResponses[0].status);

  // The denied state holds at phone width without sideways scrolling.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(denied).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

async function audit(page: Page, label: string) {
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(result.violations.map((v) => `${label} ${size.width}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
    if (size.width === 390)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${label} overflows at 390`).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('a granted operator sees the console, grants and revokes through the UI, and it passes axe', async ({ context, page, baseURL }) => {
  test.setTimeout(120_000);
  const { operator, target } = await seedOperator(context, baseURL!);
  const adminResponses: { method: string; path: string; status: number }[] = [];
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith('/api/admin/')) adminResponses.push({ method: response.request().method(), path: pathname, status: response.status() });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  const me = await (await context.request.get('/api/auth/user')).json();
  expect(me.id).toBe(operator.id);
  expect(me.isSuperAdmin).toBe(true);

  // Overview: every section card renders from the real backend.
  await page.goto('/admin');
  await expect(page.getByRole('heading', { level: 1, name: 'Operations' })).toBeVisible();
  await expect(page.getByTestId('admin-sections')).toBeVisible();
  for (const id of ['api', 'queue', 'providers', 'usage', 'storage', 'exports', 'auth', 'connectors', 'capabilities'])
    await expect(page.getByTestId(`admin-section-${id}`)).toBeVisible();
  await expect(page.getByTestId('admin-denied')).toHaveCount(0);
  await expect(page.getByTestId('link-operations')).toBeVisible();
  // Contract v3: versioned, and each provider row carries its own status.
  const contract = await (await context.request.get('/api/admin/overview')).json();
  expect(contract.contractVersion).toBe(3);
  const providerStatuses = page.getByTestId('admin-section-providers').getByTestId('provider-status');
  await expect(providerStatuses.first()).toBeVisible();
  expect(await providerStatuses.count()).toBe(contract.sections.providers.data.providers.length);
  await audit(page, 'overview');

  // Grants: grant the second Google-linked user, then revoke it, in the UI.
  const views = page.getByRole('navigation', { name: 'Operations views' });
  await views.getByRole('link', { name: 'Grants' }).click();
  await expect(page.getByRole('table', { name: 'Operator grants' })).toBeVisible();
  const form = page.getByTestId('admin-grant-form');
  await form.getByLabel('User id').fill(target.id);
  await form.getByLabel('Reason').fill('e2e cover rotation');
  const granted = page.waitForResponse((r) => r.url().endsWith('/api/admin/grants') && r.request().method() === 'POST');
  await form.getByRole('button', { name: 'Grant access' }).click();
  const grantResponse = await granted;
  expect(grantResponse.status()).toBe(201);
  // The real browser request carried what the CSRF guard requires.
  const grantHeaders = await grantResponse.request().allHeaders();
  expect(grantHeaders['origin']).toBe(new URL(baseURL!).origin);
  expect(grantHeaders['content-type']).toBe('application/json');
  await expect(page.getByTestId('admin-grant-done')).toContainText(`Access granted to ${target.id}.`);
  const targetRow = page.getByTestId('admin-grant-row').filter({ hasText: target.id });
  await expect(targetRow).toContainText('active');
  await expect(page.getByTestId('admin-grant-error')).toHaveCount(0);
  await audit(page, 'grants');

  await targetRow.getByRole('button', { name: `Revoke access for ${target.id}` }).click();
  await targetRow.getByLabel(`Reason for revoking ${target.id}`).fill('e2e cover ended');
  const revoked = page.waitForResponse((r) => r.url().endsWith(`/api/admin/grants/${target.id}/revoke`));
  await targetRow.getByRole('button', { name: 'Confirm revoke' }).click();
  expect((await revoked).status()).toBe(200);
  await expect(targetRow).toContainText('revoked');
  await expect(page.getByTestId('admin-revoke-error')).toHaveCount(0);
  // The operator's own grant is untouched.
  await expect(page.getByTestId('admin-grant-row').filter({ hasText: 'e2e seeded operator' })).toContainText(`${operator.id}active`);

  // Audit history records both changes against the operator.
  await views.getByRole('link', { name: 'Audit history' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Audit history' })).toBeVisible();
  const rows = page.getByTestId('admin-audit-row');
  await expect(rows.filter({ hasText: 'admin.grant' }).filter({ hasText: target.id })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'admin.revoke' }).filter({ hasText: target.id })).toHaveCount(1);
  await audit(page, 'audit');

  // A cross-origin write is still refused by the same backend.
  const forged = await context.request.post(`/api/admin/grants`, { headers: { Origin: 'https://attacker.example.test' }, data: { userId: target.id, reason: 'forged' } });
  expect(forged.status()).toBe(403);

  expect(adminResponses.filter((r) => r.status >= 400)).toEqual([]);
  expect(adminResponses.filter((r) => r.method === 'POST').map((r) => `${r.path} ${r.status}`)).toEqual([
    '/api/admin/grants 201',
    `/api/admin/grants/${target.id}/revoke 200`,
  ]);
});

test('an operator settles held credits once, after seeing what it does, and it passes axe', async ({ context, page, baseURL }) => {
  test.setTimeout(120_000);
  const { target } = await seedOperator(context, baseURL!);
  await holdCredits(target.id, 'image:e2e-synthetic-request');
  await holdEndedJob(target.id, 'job-e2e-ended');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/admin/credits');
  const held = page.getByTestId('held-credit').filter({ hasText: 'image:e2e-synthetic-request' });
  await expect(held).toContainText('3 credits held');
  const ended = page.getByTestId('held-credit').filter({ hasText: 'job-e2e-ended' });
  await expect(ended.getByTestId('held-credit-provider-id')).toHaveText('e2e-provider-task');
  await expect(ended.getByTestId('held-credit-waits')).toContainText('You can settle it here from');
  await expect(ended.getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('held-credits-more')).toHaveText('Showing all 2.');
  await held.getByRole('radio', { name: 'It ran, and the person did not get the result' }).check();
  await held.getByLabel('What you checked, and where').fill('e2e provider log');
  await held.getByRole('button', { name: 'Settle' }).click();
  await expect(held.getByTestId('held-credit-effect')).toContainText('still counts towards the spend limit');
  await audit(page, 'held credits');
  if (process.env.SHOT) for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 844 }); await page.screenshot({ path: `${process.env.SHOT}-${width}.png` }); }
  await held.getByRole('button', { name: 'Confirm settlement' }).click();
  await expect(held.getByTestId('held-credit-done')).toHaveText('Settled. Charged: 0 credits. Returned: 3 credits.');
  await page.reload();
  await expect(page.getByTestId('held-credits-more')).toHaveText('Showing all 1.');
  await expect(held).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Operations views' }).getByRole('link', { name: 'Audit history' }).click();
  await expect(page.getByTestId('admin-audit-row').filter({ hasText: 'admin.settle-credits' }).filter({ hasText: target.id })).toHaveCount(1);
});

test("Fleet separates unavailable and observed fixture data and stays keyboard accessible", async ({ context, page, baseURL }) => {
  await seedOperator(context, baseURL!);
  await page.goto("/admin");
  const link = page.getByRole("link", { name: "Fleet", exact: true });
  await link.press("Enter");
  await expect(page.getByText("Fleet telemetry is unavailable in this environment.")).toBeVisible();
  await expect(page.getByText("Queued fixtures")).toHaveCount(0);

  let calls = 0;
  await page.route("**/api/admin/fleet", route => {
    calls++;
    return route.fulfill({ json: {
      environment: "test", asOf: new Date().toISOString(), partial: false,
      pools: [{ id: "studio", site_class: "studio", dispatch_enabled: 0 }],
      nodes: [{ id: "fixture-node", pool: "studio", slots: [{ vramBytes: 16 * 1024 ** 3 }], status: "draining", lastSeen: null }],
      queue: {
        scope: "local-fixture", queued: 2, oldestWaitMs: null, multipleSlotsRequired: 1,
        ...(calls > 1 ? { waitingReasons: { poolPaused: 1, noReadyNode: 0, noCompatibleGpu: 0, compatibleNodesBusy: 0 } } : {}),
      },
    } });
  });
  await page.reload();
  await expect(page.getByRole("table", { name: "Fleet nodes" })).toBeVisible();
  await expect(page.getByText("draining", { exact: true })).toBeVisible();
  await expect(page.getByText("Dispatch paused", { exact: false })).toBeVisible();
  await expect(page.getByRole("table", { name: "Fleet nodes" }).getByText("16 GiB", { exact: true })).toBeVisible();
  await expect(page.getByText("Not reported", { exact: true })).toHaveCount(2);
  const before = calls;
  await expect(page.getByText("Pool dispatch paused", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Refresh fleet" }).press("Enter");
  await expect.poll(() => calls).toBeGreaterThan(before);
  await expect(page.getByText("Pool dispatch paused", { exact: true })).toBeVisible();
  await expect(page.getByText("Compatible nodes busy", { exact: true })).toHaveCount(0);
  await audit(page, "fleet");
});
