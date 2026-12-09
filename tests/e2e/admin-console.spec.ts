import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';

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

// #129/#130: a granted operator. The operator is seeded straight into the
// disposable LOCAL D1 the e2e Worker runs on (scripts/e2e-server.mjs), the way
// studio.spec.ts stages local R2 objects: a user with a Google identity, a
// grant bound to that subject and a Google session row whose id is the
// SHA-256 of the cookie token, exactly as worker/auth/session.ts stores it.
// No route, flag or code path in the Worker can do this.
async function localD1(sql: string) {
  const { readFile } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { configPath, statePath } = JSON.parse(await readFile(new URL('../../.wrangler/e2e-runtime.json', import.meta.url), 'utf8'));
  await promisify(execFile)(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'scenographist', '--local', '--config', configPath, '--persist-to', statePath, '--command', sql], { env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
}

async function seedOperator(context: BrowserContext, baseURL: string) {
  const { createHash, randomBytes, randomUUID } = await import('node:crypto');
  const run = randomUUID().slice(0, 8);
  const operator = { id: `e2e-operator-${run}`, sub: `e2e-google-operator-${run}` };
  const target = { id: `e2e-target-${run}`, sub: `e2e-google-target-${run}` };
  const token = randomBytes(32).toString('base64url');
  const sessionId = createHash('sha256').update(token).digest('hex');
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const q = (value: string) => `'${value.replace(/'/g, "''")}'`;
  await localD1([
    `INSERT INTO users (id, email, google_id, auth_provider) VALUES (${q(operator.id)}, ${q(`${operator.id}@example.test`)}, ${q(operator.sub)}, 'google')`,
    `INSERT INTO users (id, email, google_id, auth_provider) VALUES (${q(target.id)}, ${q(`${target.id}@example.test`)}, ${q(target.sub)}, 'google')`,
    // The first seed stands in for the bootstrap; a later one in the same
    // database (a retry) is issued by an existing usable grant, because the
    // migration's triggers allow one bootstrap only.
    `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason) VALUES (${q(`e2e-grant-${run}`)}, ${q(operator.id)}, ${q(operator.sub)}, (SELECT g.user_id FROM admin_grants g JOIN users u ON u.id = g.user_id WHERE g.revoked_at IS NULL AND u.google_id = g.google_sub LIMIT 1), ${q(new Date().toISOString())}, 'e2e seeded operator')`,
    `INSERT INTO sessions (id, user_id, expires_at, auth_method, auth_subject) VALUES (${q(sessionId)}, ${q(operator.id)}, ${expires}, 'google', ${q(operator.sub)})`,
  ].join('; '));
  const { hostname } = new URL(baseURL);
  await context.addCookies([{ name: 'scenographist_session', value: token, domain: hostname, path: '/', httpOnly: true, sameSite: 'Lax', expires }]);
  return { operator, target };
}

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
  // Contract v2: versioned, and each provider row carries its own status.
  const contract = await (await context.request.get('/api/admin/overview')).json();
  expect(contract.contractVersion).toBe(2);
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
