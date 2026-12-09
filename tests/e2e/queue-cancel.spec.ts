import { expect, test, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';

test.use({ screenshot: 'off', trace: 'off' });

/** Seed only the disposable E2E D1, never a remote binding. No provider is
 * configured or called. Synthetic jobs deliberately have no queued messages. */
async function seed(userId: string) {
  const { configPath, statePath } = JSON.parse(await readFile(new URL('../../.wrangler/e2e-runtime.json', import.meta.url), 'utf8'));
  const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const ids = Object.fromEntries(['queued', 'running', 'succeeded', 'blocked', 'interrupted'].map(status => [status, `${status}-${crypto.randomUUID()}`]));
  const sql = Object.entries(ids).map(([status, id]) => `INSERT INTO generation_jobs (id,user_id,kind,status,prompt,provider,quality,cost_credits,provider_job_id,status_reason,started_at,finished_at,request_json) VALUES (${quoted(id)},${quoted(userId)},'object',${quoted(status)},'Synthetic queue fixture','meshy','draft',20,${status === 'running' ? "'recorded-remote'" : 'NULL'},${status === 'blocked' ? "'Provider permission unavailable'" : status === 'interrupted' ? "'Processing interrupted; inspect provider before retrying'" : 'NULL'},${status === 'running' ? "datetime('now')" : 'NULL'},${['queued', 'running'].includes(status) ? 'NULL' : "datetime('now')"},NULL);`).join('\n');
  await promisify(execFile)(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'scenographist', '--local', '--config', configPath, '--persist-to', statePath, '--command', sql], { env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
  return ids;
}

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 24; i++) {
    if (await target.evaluate(element => document.activeElement === element)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

for (const width of [390, 1280]) {
  test(`Queue cancellation is owner-scoped, persistent and keyboard-confirmed at ${width}px`, async ({ page, context, browser }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixtureOwner(context, `queue-cancel-${width}`);
    const user = await (await context.request.get('/api/auth/user')).json() as { id: string };
    const ids = await seed(user.id);
    const stranger = await browser.newContext();
    try {
      expect((await stranger.request.post(`/api/jobs/${ids.queued}/cancel`)).status()).toBe(401);
      await fixtureOwner(stranger, `queue-cancel-stranger-${width}`);
      for (const status of ['queued', 'running', 'succeeded'])
        expect((await stranger.request.post(`/api/jobs/${ids[status]}/cancel`)).status()).toBe(404);
    } finally { await stranger.close(); }
    expect((await context.request.post(`/api/jobs/${ids.succeeded}/cancel`)).status()).toBe(409);
    await page.goto('/queue');
    const queued = page.locator(`[data-queue-item="job:${ids.queued}"]`);
    await expect(queued).toBeVisible();
    // The queue's actual arrow navigation starts on the group, then moves
    // through job rows. No click/focus injection is used to open the panel.
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('ArrowDown');
      await expect(page.locator('[data-queue-item][aria-current="true"]')).toBeFocused();
      if (await queued.evaluate(element => document.activeElement === element)) break;
    }
    await expect(queued).toBeFocused();
    await page.keyboard.press('Enter');
    const panel = page.getByRole('dialog');
    const cancel = panel.getByRole('button', { name: 'Cancel job', exact: true });
    await tabTo(page, cancel);
    await page.keyboard.press('Enter');
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByRole('button', { name: 'Keep job' })).toBeFocused();
    const before = await (await context.request.get(`/api/generate/jobs/${ids.queued}`)).json();
    expect(before.status).toBe('queued');
    await page.keyboard.press('Escape');
    await expect(confirmation).toHaveCount(0);
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(confirmation).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(confirmation.getByRole('button', { name: 'Cancel job', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panel.getByTestId('job-reason')).toHaveText('Cancelled by the owner');
    await expect(panel.getByText('A cancelled job cannot be retried.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Cancel job', exact: true })).toHaveCount(0);
    const cancelled = await context.request.post(`/api/jobs/${ids.queued}/cancel`);
    expect(cancelled.status()).toBe(200);
    expect(await cancelled.json()).toMatchObject({ status: 'cancelled', costCredits: null });
    const running = await context.request.post(`/api/jobs/${ids.running}/cancel`);
    expect(running.status()).toBe(200);
    expect(await running.json()).toMatchObject({ status: 'cancelled', costCredits: 20 });
    for (const status of ['cancelled', 'blocked'])
      expect((await context.request.post(`/api/jobs/${ids[status === 'cancelled' ? 'queued' : status]}/retry`)).status()).toBe(409);
    await page.reload();
    await page.getByLabel('Filter by status').selectOption('cancelled');
    const group = page.getByRole('button', { name: 'Toggle No scene' });
    await expect(group).toBeVisible();
    if (await group.getAttribute('aria-expanded') === 'false') await group.press('Enter');
    await expect(page.getByText('Cancelled by the owner', { exact: true })).toHaveCount(2);
    await page.getByLabel('Filter by status').selectOption('blocked');
    await expect(page.getByText('Provider permission unavailable', { exact: true })).toBeVisible();
    await page.getByLabel('Filter by status').selectOption('interrupted');
    await expect(page.getByText('Processing interrupted; inspect provider before retrying', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(axe.violations.map(v => ({ id: v.id, impact: v.impact }))).toEqual([]);
  });
}
