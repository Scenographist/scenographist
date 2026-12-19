import { recordedAssistance } from './recorded-assistance';
import { briefDestinationKnown, openBrief } from './brief-destination';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect, test, type BrowserContext } from '@playwright/test';
import compatibility from '../../evals/breakdown/compatibility.json' with { type: 'json' };
import { fixtureOwner } from './fixture-auth';

// #6 designer handoff: a stored draft breakdown (a recorded response, seeded in
// the local D1 because the e2e Worker has no AI binding) is edited in the New
// scene sheet, confirmed, and opened in Studio through the normal app entry.
// Only the create response is supplied; edits, confirmation, the scene and its
// reload are the real Worker.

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

type SceneObject = { id: string; name: string; role: string; size: { width: number; depth: number; height: number }; material: string | null; provenance: string; position: { x: number; y: number; z: number } };
type Scene = { id: string; bounds: { width: number; depth: number; height: number }; objects: SceneObject[]; revision: number };

test('an edited breakdown opens in Studio with its quantities, units, provenance, bounds and materials, and survives an inspector edit and reopen', async ({ page, context }) => {
  test.setTimeout(150_000);
  await fixtureOwner(context, 'breakdown-to-studio');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Rehearsal studio', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const breakdownId = await seedDraft(context, project.id);
  await recordedAssistance(page);
  await page.route('**/api/breakdowns', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const stored = await context.request.get(`/api/breakdowns/${breakdownId}`);
    await route.fulfill({ status: 201, json: await stored.json() });
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  // Normal entry: the Dashboard brief opens the New scene sheet.
  await page.goto('/dashboard');
  await briefDestinationKnown(page);
  await page.getByRole('textbox', { name: 'Brief' }).fill(fixture.brief);
  await page.getByRole('textbox', { name: 'Brief' }).press('ControlOrMeta+Enter');
  const start = page.getByRole('button', { name: 'Start breakdown', exact: true });
  if (await start.isVisible().catch(() => false)) await start.click();
  await expect(page.getByLabel('Element 1', { exact: true })).toHaveValue('Bench');

  // The designer raises the benches to five and gives the lectern a material.
  await page.getByLabel('Quantity 1', { exact: true }).fill('5');
  await page.getByLabel('Quantity 1', { exact: true }).blur();
  await page.getByLabel('Material 2', { exact: true }).fill('birch ply');
  await page.getByLabel('Material 2', { exact: true }).blur();
  await expect.poll(async () => ((await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json()) as { rows: { quantity: number; material: string }[] }).rows.map((r) => [r.quantity, r.material]))
    .toEqual([[5, 'oak'], [1, 'birch ply']]);
  await page.getByRole('button', { name: 'Review confirmation' }).click();
  await expect(page.getByTestId('confirm-type-counts')).toContainText('6');
  await page.getByRole('button', { name: /Draft blockout/ }).click();
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = page.url().split('/studio/')[1].split(/[?#]/)[0];

  // Saved JSON: the edited counts, canonical metres, exact provenance, venue and materials.
  const saved = await (await context.request.get(`/api/scenes/${sceneId}`)).json() as Scene;
  expect(saved.bounds).toEqual(fixture.fixedDimensions);
  expect(saved.objects.map((o) => [o.name, o.role, o.size, o.material, o.provenance])).toEqual([
    ...[1, 2, 3, 4, 5].map((n) => [`Bench ${n}`, 'Bench', { width: 1.8, depth: 0.45, height: 0.45 }, 'oak', 'exact']),
    ['Lectern', 'Lectern', { width: 0.6, depth: 0.5, height: 1.2 }, 'birch ply', 'exact'],
  ]);
  expect(new Set(saved.objects.map((o) => o.id)).size).toBe(6);

  // Studio shows the same objects; choose one bench in the outliner.
  const bench = page.getByRole('treeitem').filter({ hasText: 'Bench 3' });
  await expect(bench).toHaveCount(1);
  await expect(page.getByRole('treeitem').filter({ hasText: /^.*Bench \d/ })).toHaveCount(5);
  await bench.click();
  // The Studio inspector panel (its aside carries no accessible name today).
  const inspector = page.getByRole('complementary').filter({ has: page.getByRole('textbox', { name: 'Role' }) });
  await expect(inspector.getByLabel('Name', { exact: true })).toHaveValue('Bench 3');
  await expect(inspector.getByRole('textbox', { name: 'Role', exact: true })).toHaveValue('Bench');
  await expect(inspector.getByRole('textbox', { name: 'Material', exact: true })).toHaveValue('oak');
  await expect(inspector).toContainText('exact');
  const third = saved.objects[2];
  for (const axis of ['width', 'depth', 'height'] as const)
    expect(Number.parseFloat(await inspector.getByLabel(`size ${axis}`, { exact: true }).inputValue())).toBeCloseTo(third.size[axis], 3);
  for (const axis of ['x', 'y', 'z'] as const)
    expect(Number.parseFloat(await inspector.getByLabel(`position ${axis}`, { exact: true }).inputValue())).toBeCloseTo(third.position[axis], 3);

  // An ordinary inspector edit, saved and read back after reopening the scene.
  const name = inspector.getByLabel('Name', { exact: true });
  await name.fill('Bench 3 DSR');
  await name.press('Tab');
  await expect.poll(async () => ((await (await context.request.get(`/api/scenes/${sceneId}`)).json()) as Scene).objects[2].name).toBe('Bench 3 DSR');
  await page.reload();
  await page.getByRole('treeitem').filter({ hasText: 'Bench 3 DSR' }).click();
  await expect(inspector.getByLabel('Name', { exact: true })).toHaveValue('Bench 3 DSR');
  await expect(inspector.getByRole('textbox', { name: 'Material', exact: true })).toHaveValue('oak');
  const reopened = await (await context.request.get(`/api/scenes/${sceneId}`)).json() as Scene;
  expect(reopened.objects).toEqual(saved.objects.map((o, i) => (i === 2 ? { ...o, name: 'Bench 3 DSR' } : o)));
  expect(reopened.bounds).toEqual(saved.bounds);

  // The brief and the edited breakdown stay attributable to this scene.
  const after = await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json() as { status: string; sceneId: string; brief: string; modelId: string; rows: { element: string; quantity: number; sourcePhrase: string | null; source: unknown }[] };
  expect(after).toMatchObject({ status: 'confirmed', sceneId, brief: fixture.brief, modelId: 'offline-recording' });
  expect(after.rows.map((r) => [r.element, r.quantity, r.sourcePhrase])).toEqual([['Bench', 5, 'two oak benches'], ['Lectern', 1, 'one lectern']]);
  expect(saved.objects.every((o) => after.rows.some((r) => r.element === o.role))).toBe(true);
  expect(errors).toEqual([]);
});

test('a size and quantity edit survives a reload, the Confirm summary reflects it, and ⌘/Ctrl+Enter drafts the blockout', async ({ page, context }) => {
  test.setTimeout(150_000);
  await fixtureOwner(context, 'breakdown-reload-shortcut');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Reload studio', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const breakdownId = await seedDraft(context, project.id);
  await recordedAssistance(page);
  await page.route('**/api/breakdowns', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ status: 201, json: await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json() });
  });
  let creates = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/breakdowns') creates++; });
  await page.goto('/dashboard');
  await openBrief(page);
  // Wait for the account's project, so the sheet keeps the draft under it.
  await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(project.id);
  await page.getByRole('textbox', { name: 'Brief' }).fill(fixture.brief);
  await page.getByRole('textbox', { name: 'Brief' }).press('ControlOrMeta+Enter');
  const start = page.getByRole('button', { name: 'Start breakdown', exact: true });
  if (await start.isVisible().catch(() => false)) await start.click();
  await expect(page.getByLabel('Element 1', { exact: true })).toHaveValue('Bench');

  // Three benches, each widened to 2.5 m.
  await page.getByLabel('Quantity 1', { exact: true }).fill('3');
  await page.getByLabel('Quantity 1', { exact: true }).blur();
  const width = page.getByLabel('width 1', { exact: true });
  await width.fill('2.5');
  await width.press('Enter');
  await width.blur();
  await expect.poll(async () => ((await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json()) as { rows: { quantity: number; size: { width: number } }[] }).rows[0])
    .toMatchObject({ quantity: 3, size: { width: 2.5 } });

  // A reload closes the sheet; the Dashboard's New scene reopens the saved draft.
  await page.reload();
  await openBrief(page);
  await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(project.id);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), `breakdown-draft:${project.id}`)).toBe(breakdownId);
  // The Dashboard's own start (not the header link, which opens the sheet
  // without a project): with no scene yet (#362) that is Start blank.
  await page.getByTestId('first-run').getByRole('button', { name: /^Start blank/ }).click();
  await expect(page.getByLabel('Quantity 1', { exact: true })).toHaveValue('3');
  expect(Number.parseFloat(await page.getByLabel('width 1', { exact: true }).inputValue())).toBeCloseTo(2.5, 3);
  await expect(page.getByText('4 elements', { exact: true })).toBeVisible();
  expect(creates).toBe(1);

  await page.getByRole('button', { name: 'Review confirmation' }).click();
  await expect(page.getByText('4 elements · footprint 10.0 m × 8.0 m · height 4.0 m', { exact: true })).toBeVisible();
  await expect(page.getByTestId('confirm-type-counts')).toHaveText('4 prop');
  // No click: the registered shortcut confirms.
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = page.url().split('/studio/')[1].split(/[?#]/)[0];
  const scene = await (await context.request.get(`/api/scenes/${sceneId}`)).json() as Scene;
  expect(scene.objects.map((o) => [o.name, o.size.width])).toEqual([['Bench 1', 2.5], ['Bench 2', 2.5], ['Bench 3', 2.5], ['Lectern', 0.6]]);
  expect(((await (await context.request.get(`/api/breakdowns/${breakdownId}`)).json()) as { status: string; sceneId: string })).toMatchObject({ status: 'confirmed', sceneId });
  expect(creates).toBe(1);
});

test('the header New scene opens the creation sheet, whose Brief step is one choice away, from the Dashboard and /projects/new', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'header-new-scene');
  const dialog = page.getByRole('dialog', { name: 'New scene' });
  const brief = dialog.getByLabel('Design brief or script page');
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Scenes' })).toBeVisible();
  await page.getByTestId('button-new-scene-header').click();
  // #353: the sheet opens on Start blank / Try a sample; the brief is under More options.
  await expect(dialog.getByTestId('creation-panel')).toBeVisible();
  await dialog.getByText('More options').click();
  await dialog.getByRole('button', { name: 'Write a brief instead' }).click();
  await expect(brief).toBeVisible();
  // #6: the relocated whole-scene controls and the no-model empty scene are on the Brief step.
  await expect(dialog.getByText('Advanced · whole-scene parameters')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Create empty scene' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await page.goto('/projects/new');
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(dialog.getByTestId('creation-panel')).toBeVisible();
  await dialog.getByText('More options').click();
  await dialog.getByRole('button', { name: 'Write a brief instead' }).click();
  await expect(brief).toBeVisible();
});
