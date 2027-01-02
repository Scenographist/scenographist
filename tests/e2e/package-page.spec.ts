import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// #1096: what the holder of a package link sees, scanned in each state. The link
// is refused on the server until the owner turns it on, so the answers are
// synthetic here; worker/test/package-links.test.ts covers the real ones.
test.use({ storageState: { cookies: [], origins: [] } });
const shared = {
  recipient: 'Synthetic workshop', purpose: 'Build the platform', expiresAt: '2027-02-01T00:00:00.000Z', pack: 'engine', target: 'godot4', units: 'm',
  limitations: ['No lights'], mayRecordChecks: true, receipt: { digest: 'a'.repeat(64), issuedAt: '2026-12-28T00:00:00.000Z' },
  files: [{ path: 'engine/manifest.json', bytes: 1200, sha256: 'b'.repeat(64), format: 'json', units: 'm', fidelity: 'exact' }],
};
// #1097: the client copy of an estimate opens on the same page.
const line = { item: 'Oak platform with a long name for the client', quantity: '4', unit: 'each', amount: '1241.40', lead: { minimum: 3, maximum: 5, assumed: true } };
const estimate = {
  kind: 'estimate', recipient: 'Synthetic library', expiresAt: '2027-02-01T00:00:00.000Z', files: [{ path: 'project-estimate.pdf' }, { path: 'project-estimate.csv' }],
  estimate: { asOf: '2026-12-28', currency: 'CAD', leadAssumption: 'Work in parallel from ordering. Lead times are business days.', rows: [line, { ...line, item: 'Rail', amount: null, lead: null }], subtotal: '1241.40', total: null, lead: null },
};
const states = [
  { state: 'open', status: 200, json: shared, heading: /godot4$/ },
  { state: 'for an estimate', status: 200, json: estimate, heading: 'Project estimate' },
  { state: 'with a password', status: 401, json: { error: 'A password is needed', details: { passwordRequired: true } }, heading: 'This link has a password' },
  { state: 'ended', status: 404, json: { error: 'Not found' }, heading: 'This link does not work' },
] as const;

for (const [width, height] of [[1440, 900], [390, 844]] as const) for (const { state, status, json, heading } of states)
  test(`a package link that is ${state} passes the automated accessibility scan at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/api/package-links/synthetic-token', (route) => route.fulfill({ status, json }));
    await page.goto('/package/synthetic-token');
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    if (state === 'open') await page.getByText('Tell the sender what you checked').click();
    expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
