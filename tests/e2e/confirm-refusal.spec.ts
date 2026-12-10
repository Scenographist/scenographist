import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect, test, type BrowserContext } from '@playwright/test';
import compatibility from '../../evals/breakdown/compatibility.json' with { type: 'json' };
import { fixtureOwner } from './fixture-auth';

// #6 (S04 handoff): a stale New scene sheet confirms a breakdown that another
// session already confirmed and whose scene was then deleted. The Worker's 409
// (#279) never rebuilds; the sheet shows its sentence, not the raw JSON, and
// keeps keyboard focus on Draft blockout. The seeding mirrors
// breakdown-to-studio.spec.ts (a recorded response in the local D1; no model).

type Recorded = { header: Record<string, unknown>; rows: { element: string; sourcePhrase: string }[] };
const fixture = compatibility.find((c) => c.id === 'units-centimetres')!;
const response = fixture.response as unknown as Recorded;
const sql = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
async function seedDraft(context: BrowserContext, projectId: string) {
  const user = await (await context.request.get('/api/auth/user')).json() as { id: string };
  const rows = response.rows.map((row) => {
    const start = fixture.brief.indexOf(row.sourcePhrase);
    return { ...row, source: { start, end: start + row.sourcePhrase.length }, assumed: false };
  });
  const id = `breakdown-e2e-${crypto.randomUUID()}`, now = new Date().toISOString();
  const statement = `INSERT INTO breakdowns (id,user_id,project_id,scene_id,brief,discipline,fixed_dimensions,reference_keys,header,rows,status,model_id,duration_ms,error,quoted_credits,created_at,updated_at) VALUES (${[
    id, user.id, projectId].map(sql).join(',')},NULL,${[fixture.brief, fixture.discipline, JSON.stringify(fixture.fixedDimensions), '[]',
    JSON.stringify(response.header), JSON.stringify(rows), 'draft', 'offline-recording'].map(sql).join(',')},1200,NULL,1,${sql(now)},${sql(now)})`;
  const { configPath, statePath } = JSON.parse(await readFile(new URL('../../.wrangler/e2e-runtime.json', import.meta.url), 'utf8'));
  await promisify(execFile)(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'scenographist', '--local', '--config', configPath, '--persist-to', statePath, '--command', statement], { env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
  return id;
}

test('a confirm refused because the confirmed scene was deleted reads plainly and keeps focus', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'confirm-deleted-scene');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic rehearsal room', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const breakdownId = await seedDraft(context, project.id);
  await page.route('**/api/breakdowns', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ status: 201, json: await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json() });
  });
  await page.goto('/dashboard');
  await page.getByRole('textbox', { name: 'Brief' }).fill(fixture.brief);
  await page.getByRole('textbox', { name: 'Brief' }).press('ControlOrMeta+Enter');
  const start = page.getByRole('button', { name: 'Start breakdown', exact: true });
  if (await start.isVisible().catch(() => false)) await start.click();
  await expect(page.getByLabel('Element 1', { exact: true })).toHaveValue('Bench');
  await page.getByRole('button', { name: 'Review confirmation' }).click();
  const draft = page.getByRole('button', { name: /Draft blockout/ });
  await expect(draft).toBeVisible();

  // Another session confirms, then deletes the scene.
  const confirmed = await context.request.post(`/api/breakdowns/${breakdownId}/confirm`, { data: {} });
  expect(confirmed.ok()).toBe(true);
  const sceneId = (await confirmed.json() as { id: string }).id;
  expect((await context.request.delete(`/api/scenes/${sceneId}`)).status()).toBeLessThan(300);
  const scenesBefore = await (await context.request.get(`/api/projects/${project.id}/scenes`)).json() as unknown[];

  await draft.focus();
  await page.keyboard.press('Enter');
  const alert = page.getByRole('alert').filter({ hasText: 'already confirmed' });
  await expect(alert).toHaveText('This breakdown was already confirmed and its scene has since been deleted. It is not rebuilt; start a new breakdown from the brief.');
  await expect(alert).not.toContainText('409');
  await expect(alert).not.toContainText('correlationId');
  await expect(draft).toBeEnabled();
  await expect(draft).toBeFocused();
  await expect(page.getByRole('button', { name: 'Back to breakdown' })).toBeVisible();
  expect(page.url()).toContain('/dashboard'); // not sent to a Studio route
  // Nothing was rebuilt.
  expect(await (await context.request.get(`/api/projects/${project.id}/scenes`)).json()).toEqual(scenesBefore);
  expect(await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json()).toMatchObject({ status: 'confirmed', sceneId: null }); // cleared when its scene was deleted
});
