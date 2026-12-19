import { recordedAssistance } from './recorded-assistance';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import compatibility from '../../evals/breakdown/compatibility.json' with { type: 'json' };
import { fixtureOwner } from './fixture-auth';
import { briefDestinationKnown } from './brief-destination';

// #6 request lifecycle through the normal Dashboard entry. The e2e Worker has no
// AI binding. A recorded draft is seeded in the local D1, under the project the
// create request names, and returned for that request. The project, the
// refusal without a binding, edits, confirmation, the scene and its reload all
// come from the real Worker.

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

/** Answers each create with a recorded draft for the project it names. `fallThrough` creates reach the real Worker. */
async function recordCreates(page: Page, context: BrowserContext, fallThrough = 0) {
  const state = { posts: 0, projects: [] as string[], ids: [] as string[], landed: 0, hold: null as Promise<void> | null };
  await recordedAssistance(page);
  await page.route('**/api/breakdowns', async (route: Route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    state.posts++;
    const body = route.request().postDataJSON() as { projectId: string; brief: string };
    state.projects.push(body.projectId);
    if (state.posts <= fallThrough) return route.fallback();
    if (state.hold) await state.hold;
    const id = await seedDraft(context, body.projectId);
    state.ids.push(id);
    await route.fulfill({ status: 201, json: await (await context.request.get(`/api/breakdowns/${id}`)).json() });
    state.landed++;
  });
  return state;
}
async function briefFromDashboard(page: Page, brief: string, projectId?: string) {
  await page.goto('/dashboard');
  // #514: Start waits for the project list; with no projects it names a new one.
  await briefDestinationKnown(page);
  if (projectId) {
    // Choose the project explicitly rather than rely on the most recent.
    const project = page.getByRole('region', { name: 'Brief' }).getByRole('combobox', { name: 'Project' });
    await expect(project.locator(`option[value="${projectId}"]`)).toHaveCount(1);
    await project.selectOption(projectId);
    await expect(project).toHaveValue(projectId);
  }
  await page.getByRole('textbox', { name: 'Brief' }).fill(brief);
  await page.getByRole('textbox', { name: 'Brief' }).press('ControlOrMeta+Enter');
  const start = page.getByRole('button', { name: 'Start breakdown', exact: true });
  if (await start.isVisible().catch(() => false)) await start.click();
}

test('a pending breakdown survives backing out: the response lands once and reopening its project restores that draft', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'breakdown-lifecycle');
  const creates = await recordCreates(page, context);
  let release!: () => void;
  creates.hold = new Promise<void>((resolve) => (release = resolve));
  await briefFromDashboard(page, fixture.brief);
  await expect.poll(() => creates.posts).toBe(1);
  const dialog = page.getByRole('dialog', { name: 'New scene' });
  await expect(dialog).toContainText('Working');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  release();
  await expect.poll(() => creates.landed, { timeout: 30_000 }).toBe(1);

  // In-app re-entry: the sheet asks for a project; the run's project restores it.
  await page.getByRole('link', { name: 'New scene' }).first().click();
  await expect(dialog).toBeVisible();
  // #353: the destination is changed from the creation view.
  await dialog.getByRole('button', { name: 'Change' }).click();
  await page.getByRole('combobox', { name: 'Project' }).selectOption(creates.projects[0]);
  await expect(page.getByLabel('Element 1', { exact: true })).toHaveValue('Bench');
  expect(creates.posts).toBe(1);
  const stored = await (await context.request.get(`/api/breakdowns/${creates.ids[0]}`)).json() as { projectId: string; status: string; sceneId: string | null };
  expect(stored).toMatchObject({ projectId: creates.projects[0], status: 'draft', sceneId: null });
});

test('a pending breakdown keeps its project when the user moves to another project', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'breakdown-lifecycle');
  const newProject = async (title: string) => (await (await context.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json()) as { id: string };
  const first = await newProject('Brief production');
  const other = await newProject('Another production');
  const creates = await recordCreates(page, context);
  let release!: () => void;
  creates.hold = new Promise<void>((resolve) => (release = resolve));
  await briefFromDashboard(page, fixture.brief, first.id);
  await expect.poll(() => creates.posts).toBe(1);
  expect(creates.projects[0]).not.toBe(other.id);
  expect(creates.projects[0]).toBe(first.id);
  await page.keyboard.press('Escape');
  await page.evaluate((url) => { history.pushState(null, '', url); dispatchEvent(new PopStateEvent('popstate')); }, `/projects/${other.id}`);
  release();
  await expect.poll(() => creates.landed, { timeout: 30_000 }).toBe(1);

  await page.getByRole('link', { name: 'New scene' }).first().click();
  // #353: change the destination in the creation view, then open the brief.
  const dialog = page.getByRole('dialog', { name: 'New scene' });
  await dialog.getByRole('button', { name: 'Change' }).click();
  await page.getByRole('combobox', { name: 'Project' }).selectOption(other.id);
  await dialog.getByText('More options').click();
  await dialog.getByRole('button', { name: 'Write a brief instead' }).click();
  await expect(page.getByRole('textbox', { name: 'Brief' }).last()).toBeVisible();
  await expect(page.getByLabel('Element 1', { exact: true })).toHaveCount(0);
  const stored = await (await context.request.get(`/api/breakdowns/${creates.ids[0]}`)).json() as { projectId: string };
  expect(stored.projectId).toBe(creates.projects[0]);
  expect(creates.posts).toBe(1);
});

test('without the AI binding nothing is stored; a fresh script-page paste then drafts once, ⌘/Ctrl+Enter confirms, and the scene reloads in its project', async ({ page, context }) => {
  test.setTimeout(180_000);
  await fixtureOwner(context, 'breakdown-lifecycle');
  const creates = await recordCreates(page, context, 1);
  const refusal = page.waitForResponse((r) => r.url().endsWith('/api/breakdowns') && r.request().method() === 'POST');
  await briefFromDashboard(page, fixture.brief);
  const refused = await refusal;
  expect(refused.status()).toBe(503);
  expect((await refused.json()).details).toEqual({ capability: 'analysis.breakdown', reason: 'binding_missing' });
  await expect(page.getByRole('dialog', { name: 'New scene' }).getByRole('alert')).toContainText('Brief breakdown is not configured on this deployment; no run was started');
  await expect(page.getByTestId('breakdown-failed')).toContainText('Nothing was added to a scene');
  await expect(page.getByTestId('button-retry-breakdown')).toHaveCount(0);

  await page.getByRole('button', { name: 'Edit brief and retry' }).click();
  // A realistic script page (9,000 characters, under the 20,000 limit), pasted as text.
  const script = (`${fixture.brief}\n\n${'INT. REHEARSAL ROOM, DAY. The cast walks the blocking again while the stage manager calls cues. '.repeat(100)}`).slice(0, 9000);
  const brief = page.getByRole('textbox', { name: 'Brief' }).last();
  await brief.fill('');
  await brief.focus();
  await page.keyboard.insertText(script);
  await page.getByRole('button', { name: 'Start breakdown', exact: true }).click();
  await expect(page.getByLabel('Element 1', { exact: true })).toHaveValue('Bench');
  expect(creates.posts).toBe(2);
  expect(creates.projects[1]).toBe(creates.projects[0]);
  await page.getByRole('button', { name: 'Review confirmation' }).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = page.url().split('/studio/')[1].split(/[?#]/)[0];

  await page.reload();
  await expect(page.getByRole('treeitem').filter({ hasText: 'Bench' }).first()).toBeVisible();
  const scene = await (await context.request.get(`/api/scenes/${sceneId}`)).json() as { projectId: string; discipline: string; objects: unknown[] };
  expect(scene).toMatchObject({ projectId: creates.projects[0], discipline: fixture.discipline });
  expect(scene.objects).toHaveLength(3);
  const run = await (await context.request.get(`/api/breakdowns/${creates.ids[0]}`)).json() as { status: string; sceneId: string };
  expect(run).toMatchObject({ status: 'confirmed', sceneId });
  // Only the recorded draft exists for this project: the refusal stored no run.
  expect(creates.ids).toHaveLength(1);
});
