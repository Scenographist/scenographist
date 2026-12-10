import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route, type TestInfo } from '@playwright/test';
import { seedOperator } from './admin-fixture';
import type { AuditEntry, Overview } from '../../client/src/components/admin/api';

// #129: read-only responses that arrive out of order, navigation away from a
// pending incident, and recovery from unavailable reads. Synthetic responses
// on a locally seeded operator; GET only.
test.use({ timezoneId: 'UTC' });

async function axe(page: Page, label: string, info: TestInfo) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
  const result = await new AxeBuilder({ page }).analyze();
  await info.attach(`axe-${label}`, { body: JSON.stringify(result), contentType: 'application/json' });
  expect(result.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) })), label).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label} overflow`).toBe(true);
}
const press = async (page: Page, role: 'button' | 'link', name: string) => { const t = page.getByRole(role, { name, exact: true }); await t.focus(); await t.press('Enter'); };

for (const width of [1440, 390]) test(`late, failed and retried read-only responses keep the newest selection and keyboard focus at ${width}px`, async ({ page, context, baseURL }, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seedOperator(context, baseURL!);
  const actual = await (await context.request.get('/api/admin/overview')).json() as Overview;
  const now = new Date().toISOString();
  const recentErrors = ['order-a', 'order-b'].map((correlationId) => ({ correlationId, route: '/api/generation', status: 502, at: now }));
  let overviewFails = 0;
  await page.route('**/api/admin/overview', (r) => overviewFails-- > 0
    ? r.fulfill({ status: 503, json: { error: 'Synthetic source unavailable' } })
    : r.fulfill({ json: { ...actual, generatedAt: new Date().toISOString(), sections: { ...actual.sections, api: { status: 'ok', asOf: now, sourceAsOf: now, reason: null, data: { windowMinutes: 60, requests: 2, errors5xx: 2, errors4xx: 0, p50Ms: 40, maxMs: 2222, byRoute: [], recentErrors } } } } }));

  // Requests named in `hold` wait until released; failures are counted down.
  const hold = new Set<string>(), held = new Map<string, Route[]>();
  const fail = { audit: 0, incident: 0 };
  const entry = (id: string, action: string): AuditEntry => ({ id, at: now, actorUserId: 'actor-a', action, target: `target-${id}`, reason: 'Synthetic order fixture', outcome: 'success', correlationId: null });
  const audit = (action: string) => [entry('1', 'alpha'), entry('2', 'beta'), entry('3', 'beta')].filter((e) => !action || e.action === action);
  await page.route('**/api/admin/audit*', (r) => {
    const params = new URL(r.request().url()).searchParams, action = params.get('action') ?? '';
    if (fail.audit > 0) { fail.audit--; return r.fulfill({ status: 503, json: { error: 'Synthetic source unavailable' } }); }
    if (hold.has(`audit:${action}`)) { held.set(`audit:${action}`, [...held.get(`audit:${action}`) ?? [], r]); return; }
    if (action === 'paged') return r.fulfill({ json: params.get('cursor') ? { entries: [entry('p2', 'paged')], nextCursor: null } : { entries: [entry('p1', 'paged')], nextCursor: 'page-2' } });
    return r.fulfill({ json: { entries: audit(action), nextCursor: null } });
  });
  await page.route('**/api/admin/incidents/*', (r) => {
    const id = decodeURIComponent(r.request().url().split('/').pop()!);
    if (fail.incident > 0) { fail.incident--; return r.fulfill({ status: 503, json: { error: 'Synthetic source unavailable' } }); }
    if (hold.has(`incident:${id}`)) { held.set(`incident:${id}`, [...held.get(`incident:${id}`) ?? [], r]); return; }
    return r.fulfill({ json: { correlationId: id, route: '/api/generation', status: 502, at: now, durationMs: id === 'order-a' ? 1111 : 2222, job: null, export: null } });
  });
  // A late response carries different, recognisable content.
  const release = async (key: string) => {
    hold.delete(key);
    for (const r of held.get(key) ?? []) await r.fulfill({ json: key.startsWith('audit')
      ? { entries: ['l1', 'l2', 'l3', 'l4'].map((id) => entry(id, 'late')), nextCursor: null }
      : { correlationId: key.slice('incident:'.length), route: '/late/route', status: 500, at: now, durationMs: 9999, job: null, export: null } }).catch(() => {});
    held.delete(key);
  };
  const rows = page.getByTestId('admin-audit-row'), count = page.getByTestId('admin-audit-count');

  // 1. Rapid filter updates: alpha is still pending when beta is applied.
  await page.goto('/admin/audit');
  await expect(rows).toHaveCount(3);
  hold.add('audit:alpha');
  await page.getByLabel('Action').fill('alpha');
  await page.keyboard.press('Enter');
  await page.getByLabel('Action').fill('beta');
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(2);
  await expect(count).toHaveText('2 entries shown · end of history');
  await release('audit:alpha');
  // The older response arrives after the newer one and changes nothing.
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  await expect(rows).toHaveCount(2);
  await expect(page.getByText('late', { exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\/admin\/audit\?action=beta$/);
  await expect(page.getByLabel('Action')).toHaveValue('beta');
  // Back to alpha reads it again rather than trusting the abandoned response.
  await page.goBack();
  await expect(page.getByLabel('Action')).toHaveValue('alpha');
  await expect(rows).toHaveCount(1);
  await expect(count).toHaveText('1 entry shown · end of history');

  // 2. Unavailable history, a Retry that fails again, then one that succeeds.
  fail.audit = 2;
  await page.getByLabel('Action').fill('beta');
  await page.keyboard.press('Enter');
  const failed = page.getByTestId('admin-failed');
  await expect(failed).toContainText('The audit history could not be loaded (HTTP 503).');
  await expect(rows).toHaveCount(0);
  await expect(count).toHaveCount(0);
  await axe(page, `order-audit-unavailable-${width}`, info);
  await press(page, 'button', 'Retry');
  await expect(failed.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  // The Retry that failed again keeps keyboard focus (it is busy, not disabled).
  await expect(failed.getByRole('button', { name: 'Retry', exact: true })).toBeFocused();
  await press(page, 'button', 'Retry');
  await expect(rows).toHaveCount(2);
  await expect(failed).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Audit history' })).toBeFocused();
  await axe(page, `order-audit-recovered-${width}`, info);

  // 3. Load more keeps focus; at the end of history it moves to the entries.
  await page.getByLabel('Action').fill('paged');
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(1);
  await press(page, 'button', 'Load more');
  await expect(rows).toHaveCount(2);
  await expect(count).toHaveText('2 entries shown · end of history');
  await expect(page.getByRole('region', { name: 'Audit entries' })).toBeFocused();

  // 4. Navigating away from a pending incident: its late answer is ignored.
  await press(page, 'link', 'Overview');
  const linkA = page.getByRole('link', { name: 'Incident order-a' });
  await expect(linkA).toBeVisible();
  // Arriving from Audit history does not jump focus to an old incident link.
  await expect(page.getByRole('link', { name: 'Overview', exact: true })).toBeFocused();
  // Refresh stays focused while it runs.
  await press(page, 'button', 'Refresh');
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeFocused();
  hold.add('incident:order-a');
  await press(page, 'link', 'Incident order-a');
  await expect(page.getByRole('heading', { name: 'Incident order-a' })).toBeFocused();
  await expect(page.getByTestId('admin-loading')).toBeVisible();
  await page.goBack();
  await expect(linkA).toBeFocused();
  hold.add('incident:order-a');
  await press(page, 'link', 'Incident order-b');
  await expect(page.getByTestId('admin-incident')).toContainText('2,222 ms');
  await release('incident:order-a');
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  await expect(page).toHaveURL(/\/admin\/incidents\/order-b$/);
  await expect(page.getByTestId('admin-incident')).toContainText('order-b');
  await expect(page.getByTestId('admin-incident')).not.toContainText('/late/route');
  await expect(page.getByTestId('admin-incident')).not.toContainText('9,999');

  // 5. Unavailable incident, then a successful Retry.
  fail.incident = 1;
  await page.reload();
  await expect(page.getByTestId('admin-failed')).toContainText('This incident could not be loaded (HTTP 503).');
  await press(page, 'button', 'Retry');
  await expect(page.getByTestId('admin-incident')).toContainText('2,222 ms');
  await expect(page.getByRole('heading', { name: 'Incident order-b' })).toBeFocused();
  await axe(page, `order-incident-recovered-${width}`, info);

  // 6. Overview refresh fails with dated figures kept, then Retry recovers.
  await press(page, 'link', 'Back to overview');
  await expect(linkA).toBeVisible();
  overviewFails = 1;
  await press(page, 'button', 'Refresh');
  await expect(page.getByTestId('admin-failed')).toContainText('The latest refresh of the overview could not be loaded (HTTP 503).');
  await expect(page.getByText('Showing the figures from the last successful load.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeFocused();
  await press(page, 'button', 'Retry');
  await expect(page.getByTestId('admin-failed')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeFocused();
  await axe(page, `order-overview-recovered-${width}`, info);
});
