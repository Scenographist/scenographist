import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { seedOperator } from './admin-fixture';
import type { AuditEntry, Overview } from '../../client/src/components/admin/api';

// #129 edge states in a real browser: a partially unavailable overview with a
// long provider reason, a correlation id with punctuation, and the narrow
// incident and history views. Synthetic responses only; the page itself may
// send GET requests alone.
test.use({ timezoneId: 'UTC' });

async function axe(page: Page, label: string, info: TestInfo) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
  const result = await new AxeBuilder({ page }).analyze();
  await info.attach(`axe-${label}`, { body: JSON.stringify(result), contentType: 'application/json' });
  expect(result.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) })), label).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label} overflow`).toBe(true);
}

for (const width of [1440, 390]) test(`partially unavailable overview, punctuated incident and history stay readable at ${width}px`, async ({ page, context, baseURL }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seedOperator(context, baseURL!);
  const actual = await (await context.request.get('/api/admin/overview')).json() as Overview;
  const now = new Date().toISOString(), old = new Date(Date.now() - 7 * 60_000).toISOString();
  const id = 'edge/a?b#c%d.e';
  const longReason = 'Provider answered 503 Service Unavailable for every generation request in the last 24 hours; the adapter will retry with backoff until the provider recovers';
  const overview: Overview = { ...actual, generatedAt: now, sections: { ...actual.sections,
    api: { status: 'degraded', asOf: now, sourceAsOf: now, reason: '1 server error in the window', data: { windowMinutes: 60, requests: 3, errors5xx: 1, errors4xx: 0, p50Ms: 40, maxMs: 1840, byRoute: [], recentErrors: [{ correlationId: id, route: '/api/generation', status: 502, at: now }] } },
    queue: { status: 'unavailable', asOf: now, sourceAsOf: null, reason: 'Queue source timed out' },
    providers: { status: 'degraded', asOf: old, sourceAsOf: old, reason: longReason, data: { providers: [{ id: 'fixture-provider', status: 'degraded', configured: true, reason: longReason, failedLast24h: 12, succeededLast24h: 0 }] } },
  } };
  const mutations: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/api/') && r.method() !== 'GET') mutations.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  await page.route('**/api/admin/overview', (r) => r.fulfill({ json: overview }));
  await page.route('**/api/admin/incidents/**', (r) => r.fulfill({ json: { correlationId: decodeURIComponent(new URL(r.request().url()).pathname.split('/').pop()!), route: '/api/generation', status: 502, at: now, durationMs: 1840, job: null, export: null } }));
  const entry = (n: number, at: string): AuditEntry => ({ id: `edge-${n}`, at, actorUserId: 'actor-a', action: 'admin.grant', target: `target-${n}`, reason: longReason, outcome: 'success', correlationId: id });
  await page.route('**/api/admin/audit*', (r) => r.fulfill({ json: { entries: [entry(1, '2026-12-11T00:00:00.000Z'), entry(2, '2026-12-10T23:59:59.000Z')], nextCursor: null } }));

  await page.goto('/admin');
  const queue = page.getByTestId('admin-section-queue');
  await expect(queue.getByTestId('section-reason')).toHaveText('Reason: Queue source timed out');
  await expect(queue.getByRole('table')).toHaveCount(0);
  const providers = page.getByTestId('admin-section-providers');
  await expect(providers.getByTestId('section-stale')).toHaveText('stale');
  await expect(providers.getByTestId('section-reason')).toContainText('backoff until the provider recovers');
  await axe(page, `edge-overview-${width}`, info);

  const link = page.getByRole('link', { name: `Incident ${id}`, exact: true });
  await link.focus();
  await link.press('Enter');
  await expect(page.getByTestId('admin-incident')).toContainText(`Correlation id${id}`);
  await expect(page.getByRole('heading', { name: `Incident ${id}` })).toBeFocused();
  await axe(page, `edge-incident-${width}`, info);
  await page.goBack();
  await expect(link).toBeFocused();

  await page.getByRole('link', { name: 'Audit history', exact: true }).click();
  await expect(page.getByTestId('admin-audit-row')).toHaveCount(2);
  await expect(page.getByTestId('admin-audit-row').first()).toContainText('2026-12-11 00:00:00 UTC');
  await axe(page, `edge-history-${width}`, info);
  expect(mutations).toEqual([]);
});
