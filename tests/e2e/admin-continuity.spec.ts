import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { seedOperator } from './admin-fixture';
import type { AuditEntry, Overview } from '../../client/src/components/admin/api';

// #129 continuity: overview → incident by correlation id → filtered audit,
// then browser Back/Forward and reload. Synthetic responses only; every
// request below is a GET against the local Worker or a fulfilled route.
test.use({ timezoneId: 'UTC' });

async function axe(page: Page, label: string, info: TestInfo) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
  const result = await new AxeBuilder({ page }).analyze();
  await info.attach(`axe-${label}`, { body: JSON.stringify(result), contentType: 'application/json' });
  expect(result.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) })), label).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label} overflow`).toBe(true);
}
const press = async (page: Page, role: 'button' | 'link', name: string) => { const t = page.getByRole(role, { name, exact: true }); await t.focus(); await t.press('Enter'); };

for (const width of [1440, 390]) test(`incident and filtered audit survive Back, Forward and reload at ${width}px`, async ({ page, context, baseURL }, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seedOperator(context, baseURL!);
  const actual = await (await context.request.get('/api/admin/overview')).json() as Overview;
  const now = new Date().toISOString(), correlation = 'continuity-fixture-1';
  const overview: Overview = { ...actual, generatedAt: now, sections: { ...actual.sections,
    api: { status: 'ok', asOf: now, sourceAsOf: now, reason: null, data: { windowMinutes: 60, requests: 3, errors5xx: 1, errors4xx: 0, p50Ms: 40, maxMs: 1840, byRoute: [], recentErrors: [{ correlationId: correlation, route: '/api/generation', status: 502, at: now }] } } } };
  await page.route('**/api/admin/overview', (r) => r.fulfill({ json: overview }));
  await page.route(`**/api/admin/incidents/${correlation}`, (r) => r.fulfill({ json: { correlationId: correlation, route: '/api/generation', status: 502, at: now, durationMs: 1840, job: null, export: null } }));
  const audits: URLSearchParams[] = [];
  const entry = (id: string, action: string): AuditEntry => ({ id, at: now, actorUserId: 'actor-a', action, target: `target-${id}`, reason: 'Synthetic continuity fixture', outcome: 'success', correlationId: correlation });
  await page.route('**/api/admin/audit*', (r) => {
    const params = new URL(r.request().url()).searchParams; audits.push(params);
    const all = [entry('1', 'admin.grant'), entry('2', 'admin.revoke')];
    return r.fulfill({ json: { entries: all.filter((e) => !params.get('action') || e.action === params.get('action')), nextCursor: null } });
  });

  // Overview → incident by keyboard.
  await page.goto('/admin');
  await press(page, 'link', `Incident ${correlation}`);
  await expect(page).toHaveURL(new RegExp(`/admin/incidents/${correlation}$`));
  await expect(page.getByTestId('admin-incident')).toContainText('1,840 ms');
  await expect(page.getByRole('heading', { name: `Incident ${correlation}` })).toBeFocused();
  await page.goBack();
  await expect(page.getByRole('link', { name: `Incident ${correlation}` })).toBeFocused();
  await page.goForward();
  await expect(page.getByTestId('admin-incident')).toContainText('1,840 ms');
  await page.reload();
  await expect(page.getByTestId('admin-incident')).toContainText('/api/generation');
  await axe(page, `continuity-incident-${width}`, info);

  // Incident → audit, filter by keyboard (Tab between fields, Enter submits).
  await press(page, 'link', 'Audit history');
  await expect(page.getByTestId('admin-audit-row')).toHaveCount(2);
  await page.getByLabel('Actor user id').focus();
  await page.keyboard.type('actor-a');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Action')).toBeFocused();
  await page.keyboard.type('admin.revoke');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('admin-audit-row')).toHaveCount(1);
  await expect(page).toHaveURL(/\/admin\/audit\?actor=actor-a&action=admin\.revoke$/);
  expect(audits.at(-1)?.get('action')).toBe('admin.revoke');

  // A second filter is its own history entry.
  await page.getByLabel('Action').fill('admin.grant');
  await press(page, 'button', 'Apply filters');
  await expect(page.getByTestId('admin-audit-row')).toHaveCount(1);
  await expect(page.getByTestId('admin-audit-row')).toContainText('admin.grant');
  await page.goBack();
  await expect(page.getByLabel('Action')).toHaveValue('admin.revoke');
  await expect(page.getByTestId('admin-audit-row')).toContainText('admin.revoke');
  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/audit$/);
  await expect(page.getByLabel('Action')).toHaveValue('');
  await expect(page.getByTestId('admin-audit-row')).toHaveCount(2);
  await page.goBack();
  await expect(page.getByTestId('admin-incident')).toContainText('1,840 ms');
  await page.goForward(); await page.goForward();
  await expect(page.getByLabel('Actor user id')).toHaveValue('actor-a');
  await expect(page.getByLabel('Action')).toHaveValue('admin.revoke');
  await expect(page.getByTestId('admin-audit-row')).toHaveCount(1);

  // Leaving and returning by Back keeps the filter; so does reload.
  await press(page, 'link', 'Overview');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('Action')).toHaveValue('admin.revoke');
  await page.reload();
  await expect(page.getByLabel('Actor user id')).toHaveValue('actor-a');
  await expect(page.getByLabel('Action')).toHaveValue('admin.revoke');
  await expect(page.getByTestId('admin-audit-row')).toHaveCount(1);
  expect(audits.at(-1)?.get('actor')).toBe('actor-a');
  expect(audits.at(-1)?.get('action')).toBe('admin.revoke');
  await axe(page, `continuity-audit-filtered-${width}`, info);

  // Clear is reachable and returns to unfiltered history in the URL too.
  await press(page, 'button', 'Clear');
  await expect(page).toHaveURL(/\/admin\/audit$/);
  await expect(page.getByTestId('admin-audit-row')).toHaveCount(2);
});
