import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { localD1, seedOperator } from './admin-fixture';
import { fixtureOwner } from './fixture-auth';

// #129 local dry run of the operator's smallest staging check. No route is
// mocked: a synthetic granted operator and a synthetic ordinary account use
// the real local Worker/D1 (#126 gate, #128 contract). The attached evidence
// has the same fields the staging operator records; see
// docs/operations-console-validation.md "Staging check".
test.use({ timezoneId: 'UTC' });

type Evidence = { step: string; role: string; url: string; adminHttp: string[]; observed: string; focus: string; axeViolations?: number };
const focusOf = (page: Page) => page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName.toLowerCase()} "${(a.textContent ?? '').trim().slice(0, 60)}"` : 'none'; });
const axeCount = async (page: Page) => (await new AxeBuilder({ page }).analyze()).violations.length;
const press = async (page: Page, role: 'button' | 'link', name: string) => { const t = page.getByRole(role, { name, exact: true }); await t.focus(); await t.press('Enter'); };

for (const width of [1440, 390]) test(`staging check dry run with local synthetic operator and ordinary accounts at ${width}px`, async ({ page, context, browser, baseURL }, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const { operator } = await seedOperator(context, baseURL!);
  const correlation = `dryrun-${operator.id.slice(-8)}`;
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  await localD1([
    `INSERT INTO request_errors(correlation_id,at,route,status,duration_ms) VALUES(${q(correlation)},${q(new Date().toISOString())},'/api/generation',502,1234)`,
    `INSERT INTO admin_audit(id,at,actor_user_id,action,target,reason,outcome,correlation_id) VALUES(${q(`${correlation}-1`)},${q(new Date().toISOString())},${q(operator.id)},'admin.grant','fixture-target','Synthetic dry run','success',${q(correlation)})`,
  ].join('; '));
  const http: string[] = [], evidence: Evidence[] = [];
  page.on('response', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/admin/')) http.push(`${r.request().method()} ${u.pathname}${u.search} ${r.status()}`); });
  const record = async (step: string, role: string, observed: string, axe = false) => {
    evidence.push({ step, role, url: new URL(page.url()).pathname + new URL(page.url()).search, adminHttp: http.splice(0), observed, focus: await focusOf(page), ...(axe ? { axeViolations: await axeCount(page) } : {}) });
  };

  // Operator 1: overview → a real recent-error incident.
  await page.goto('/admin');
  const link = page.getByRole('link', { name: `Incident ${correlation}`, exact: true });
  await expect(link).toBeVisible();
  await record('1 overview', 'operator', `${await page.getByTestId('section-status').count()} sections with text status`, true);
  await press(page, 'link', `Incident ${correlation}`);
  await expect(page.getByTestId('admin-incident')).toContainText('1,234 ms');
  await expect(page.getByRole('heading', { name: `Incident ${correlation}` })).toBeFocused();
  await record('2 incident', 'operator', (await page.getByTestId('admin-incident').innerText()).replace(/\s+/g, ' '), true);
  await page.goBack();
  await expect(link).toBeFocused();
  await record('3 back to overview', 'operator', 'incident link focused');

  // Operator 2: filtered audit, Back/Forward, reload.
  await press(page, 'link', 'Audit history');
  await page.getByLabel('Actor user id').fill(operator.id);
  await page.getByLabel('Action').fill('admin.grant');
  await press(page, 'button', 'Apply filters');
  await expect(page).toHaveURL(new RegExp(`/admin/audit\\?actor=${operator.id}&action=admin\\.grant$`));
  const rows = page.getByTestId('admin-audit-row'), count = page.getByTestId('admin-audit-count');
  await expect(rows.filter({ hasText: correlation })).toHaveCount(1);
  const shown = await count.innerText();
  await record('4 filtered audit', 'operator', shown, true);
  await page.goBack();
  await expect(page.getByLabel('Action')).toHaveValue('');
  await page.goForward();
  await expect(page.getByLabel('Action')).toHaveValue('admin.grant');
  await expect(count).toHaveText(shown);
  await record('5 back/forward', 'operator', await count.innerText());
  await page.reload();
  await expect(page.getByLabel('Actor user id')).toHaveValue(operator.id);
  await expect(count).toHaveText(shown);
  await record('6 reload', 'operator', await count.innerText(), true);

  // Ordinary account: direct entry is refused, nothing is shown.
  const ordinary = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 } });
  await fixtureOwner(ordinary, `dryrun-ordinary-${width}`);
  const other = await ordinary.newPage();
  const otherHttp: string[] = [];
  other.on('response', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/admin/')) otherHttp.push(`${r.request().method()} ${u.pathname} ${r.status()}`); });
  await other.goto('/admin/audit?actor=anything');
  await expect(other.getByTestId('admin-denied')).toBeVisible();
  await expect(other.getByTestId('admin-audit-row')).toHaveCount(0);
  await expect(other.getByTestId('link-operations')).toHaveCount(0);
  evidence.push({ step: '7 ordinary direct entry', role: 'ordinary', url: '/admin/audit?actor=anything', adminHttp: otherHttp, observed: (await other.getByTestId('admin-denied').innerText()).replace(/\s+/g, ' '), focus: await focusOf(other), axeViolations: (await new AxeBuilder({ page: other }).analyze()).violations.length });
  await ordinary.close();

  await info.attach(`staging-dryrun-evidence-${width}`, { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' });
  console.log(JSON.stringify(evidence));
  expect(evidence.every((e) => (e.axeViolations ?? 0) === 0)).toBe(true);
  expect(evidence.flatMap((e) => e.adminHttp).every((h) => h.startsWith('GET '))).toBe(true);
  expect(evidence.filter((e) => e.role === 'operator').flatMap((e) => e.adminHttp).every((h) => h.endsWith(' 200'))).toBe(true);
  expect(evidence.at(-1)!.adminHttp).toEqual(['GET /api/admin/audit 403']);
});
