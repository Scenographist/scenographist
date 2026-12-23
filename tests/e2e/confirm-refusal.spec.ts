import { recordedAssistance } from './recorded-assistance';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import compatibility from '../../evals/breakdown/compatibility.json' with { type: 'json' };
import { fixtureOwner } from './fixture-auth';
import { briefDestinationKnown, openBrief } from './brief-destination';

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

/** A seeded draft opened from the Dashboard Brief, at the Confirm step. */
async function atConfirm(page: Page, context: BrowserContext, group: string, title = 'Synthetic rehearsal room') {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const breakdownId = await seedDraft(context, project.id);
  await recordedAssistance(page);
  await page.route('**/api/breakdowns', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ status: 201, json: await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json() });
  });
  await page.goto('/dashboard');
  await briefDestinationKnown(page);
  await page.getByRole('textbox', { name: 'Brief' }).fill(fixture.brief);
  await page.getByRole('textbox', { name: 'Brief' }).press('ControlOrMeta+Enter');
  const start = page.getByRole('button', { name: 'Start breakdown', exact: true });
  if (await start.isVisible().catch(() => false)) await start.click();
  await expect(page.getByLabel('Element 1', { exact: true })).toHaveValue('Bench');
  await page.getByRole('button', { name: 'Review confirmation' }).click();
  const draft = page.getByRole('button', { name: /Draft blockout/ });
  await expect(draft).toBeVisible();
  return { project, breakdownId, draft };
}
const scenesOf = async (context: BrowserContext, projectId: string) => await (await context.request.get(`/api/projects/${projectId}/scenes`)).json() as { id: string }[];

test('a confirm refused because the confirmed scene was deleted reads plainly and keeps focus', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'confirm-deleted-scene');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic rehearsal room', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const breakdownId = await seedDraft(context, project.id);
  await recordedAssistance(page);
  await page.route('**/api/breakdowns', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ status: 201, json: await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json() });
  });
  await page.goto('/dashboard');
  await briefDestinationKnown(page);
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

test('a breakdown another session already confirmed opens its stored scene instead of building a second one', async ({ page, context }) => {
  test.setTimeout(120_000);
  const { project, breakdownId, draft } = await atConfirm(page, context, 'confirm-already-stored');
  const confirmed = await context.request.post(`/api/breakdowns/${breakdownId}/confirm`, { data: {} });
  const sceneId = (await confirmed.json() as { id: string }).id;
  // Stored completed state: not a refusal, the existing scene opens.
  await draft.click();
  await expect(page).toHaveURL(new RegExp(`/studio/${sceneId}$`));
  await expect(page.getByRole('alert').filter({ hasText: /confirm|refus|409/i })).toHaveCount(0);
  expect((await scenesOf(context, project.id)).map((s) => s.id)).toEqual([sceneId]);
});

test('a transient refusal is retried from the keyboard and opens the one new scene', async ({ page, context }) => {
  test.setTimeout(120_000);
  const { project, breakdownId, draft } = await atConfirm(page, context, 'confirm-transient');
  await page.route(`**/api/breakdowns/${breakdownId}/confirm`, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic outage; nothing was saved', correlationId: 'synthetic' }) }), { times: 1 });
  await draft.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Synthetic outage' })).toHaveText('Synthetic outage; nothing was saved');
  await expect(draft).toBeFocused();
  expect(await scenesOf(context, project.id)).toEqual([]);
  // The correctable refusal is retried with the same key; the accepted retry opens Studio.
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = page.url().split('/studio/')[1].split(/[?#]/)[0];
  expect((await scenesOf(context, project.id)).map((s) => s.id)).toEqual([sceneId]);
  await expect(page.getByRole('dialog')).toHaveCount(0); // the sheet closed with the accepted confirm
  // Focus after the accepted retry is Studio's own landing focus, not the closed sheet.
  expect(await page.evaluate(() => !!document.activeElement && !document.activeElement.closest('[role="dialog"]'))).toBe(true);
});

test('closing the sheet after a refusal and opening another project shows no stale error', async ({ page, context }) => {
  test.setTimeout(120_000);
  const { breakdownId, draft } = await atConfirm(page, context, 'confirm-stale-error');
  await page.route(`**/api/breakdowns/${breakdownId}/confirm`, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic outage; nothing was saved' }) }), { times: 1 });
  await draft.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Synthetic outage' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const other = await (await context.request.post('/api/projects', { data: { title: 'Second synthetic room', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  await page.goto('/dashboard');
  await openBrief(page);
  const brief = page.getByRole('region', { name: 'Brief' });
  await brief.getByRole('combobox', { name: 'Project' }).selectOption(other.id);
  await brief.getByRole('textbox', { name: 'Brief' }).fill('A second synthetic brief: one small room with a table and two chairs');
  await brief.getByRole('textbox', { name: 'Brief' }).press('ControlOrMeta+Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  // The second run finishes (recorded reply) and still shows no earlier error.
  await expect(page.getByLabel('Element 1', { exact: true })).toHaveValue('Bench');
  await expect(page.getByRole('alert').filter({ hasText: 'Synthetic outage' })).toHaveCount(0);
});

// #6: a stale sheet confirms only the rows it reviewed. The sheet sends the
// draft's updatedAt with its saves and its confirm; the route (#338) answers
// 409 draft_changed and writes nothing when another session edited the rows
// since. The refusal reads plainly and focus stays on Draft blockout.
test('a stale sheet does not confirm rows another session changed after it was reviewed', async ({ page, context }) => {
  test.setTimeout(120_000);
  const { project, breakdownId, draft } = await atConfirm(page, context, 'confirm-stale-rows');
  const reviewed = await page.getByTestId('confirm-type-counts').textContent();
  const stored = await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json() as { rows: Record<string, unknown>[]; header: unknown };
  const rows = stored.rows.map(({ source, assumed, ...row }) => ({ ...row, quantity: 9 }));
  expect((await context.request.patch(`/api/breakdowns/${breakdownId}`, { data: { rows, header: stored.header } })).ok()).toBe(true);
  await expect(page.getByTestId('confirm-type-counts')).toHaveText(reviewed!); // the sheet still shows what was reviewed
  await draft.focus();
  await page.keyboard.press('Enter');
  const alert = page.getByRole('alert').filter({ hasText: /changed/i });
  await expect(alert).toBeVisible({ timeout: 10_000 });
  await expect(alert).not.toContainText('409');
  await expect(alert).not.toContainText('draft_changed');
  await expect(draft).toBeFocused();
  expect(await scenesOf(context, project.id)).toEqual([]);
  expect(await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json()).toMatchObject({ status: 'draft' });
});
