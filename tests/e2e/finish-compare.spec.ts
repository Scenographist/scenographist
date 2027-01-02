import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { localD1 } from './admin-fixture';
import { fixtureOwner } from './fixture-auth';
import { cubeGlb } from './fixture-glb';
import { closeSizes, pickObject, sizePanel, toAdvanced } from './simple-studio';
import type { Scene } from '../../shared/scene';

/** A finished object beside what is there now. The finished job is a fixture row over a synthetic model: nothing is
 * generated or paid for. Putting it in, Undo and the scene are real. */
test.use({ storageState: { cookies: [], origins: [] } });

const shot = async (page: Page, name: string) => { if (process.env.FINISH_SHOTS) await page.screenshot({ path: `${process.env.FINISH_SHOTS}/${name}.png` }); };

async function setup(page: Page, context: BrowserContext, owner = 'finish-compare') {
  await fixtureOwner(context, owner);
  const api = context.request;
  const user = await (await api.get('/api/auth/user')).json() as { id: string };
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic gallery', category: 'interior-design', chatType: 'concept' } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Gallery A', discipline: 'interior', bounds: { width: 8, depth: 6, height: 4 } } })).json() as Scene;
  const path = `/api/scenes/${made.id}`, read = async () => await (await api.get(path)).json() as Scene;
  const added = await api.post(`${path}/ops`, { data: { baseRevision: made.revision, ops: [{ type: 'add', object: {
    id: 'plinth', name: 'Plinth', parentId: null, group: 'set', role: 'plinth', kind: 'column', params: {}, position: { x: 1, y: 0.5, z: -1 },
    size: { width: 0.6, height: 1, depth: 0.6 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  } }] } });
  expect(added.status()).toBe(200);
  const model = await (await api.post('/api/assets', { data: cubeGlb(), headers: { 'Content-Type': 'model/gltf-binary' } })).json() as { key: string };
  const job = `e2e-finish-${crypto.randomUUID()}`, at = new Date().toISOString();
  await localD1(`INSERT INTO generation_jobs (id, user_id, project_id, kind, status, prompt, provider, r2_key, output_keys, scene_id, object_id, quality, candidate_index, progress, finished_at, created_at, updated_at)
    VALUES ('${job}', '${user.id}', '${project.id}', 'object', 'succeeded', 'limewash plinth', 'fixture', '${model.key}', '["${model.key}"]', '${made.id}', 'plinth', 'draft', 0, 100, '${at}', '${at}', '${at}')`);
  const posts: string[] = [], failures: string[] = [];
  page.on('request', (request) => { if (request.method() === 'POST' && /\/api\/(jobs|scenes|generate)/.test(request.url())) posts.push(new URL(request.url()).pathname); });
  page.on('pageerror', (error) => failures.push(error.message));
  await page.goto(`/studio/${made.id}`);
  const sheet = page.getByRole('dialog', { name: 'Plinth' });
  return { path, job, read, posts, failures, model: model.key, sheet, said: sheet.getByRole('region', { name: 'Your decision' }).getByRole('status'),
    plinth: async () => (await read()).objects[0] };
}
const compare = (page: Page) => page.getByRole('button', { name: 'Compare with what is there now' });

for (const [width, height] of [[1440, 900], [1024, 768], [844, 390], [390, 844]] as const) test(`compare, leave, put in and undo in the simple Studio at ${width} × ${height}`, async ({ page, context }) => {
  await page.setViewportSize({ width, height });
  // An owner per size: the four sizes together pass one account's limit of 100 requests a minute.
  const { path, job, plinth, posts, failures, model, sheet, said } = await setup(page, context, `finish-compare-${width}`);
  const before = await plinth(), canvases = page.locator('canvas');
  await pickObject(page, 'Plinth');
  const resting = await canvases.count();
  await compare(page).click();
  await expect(said).toContainText('Nothing has changed yet.');
  const now = sheet.getByRole('region', { name: 'In the scene now' }), finished = sheet.getByRole('region', { name: 'Finished, not in the scene yet' });
  await expect(finished).toContainText('fills 60 % of the box');
  await expect(canvases).toHaveCount(resting + 2);
  // The sheet slides in; two boxes read while it moves cannot be compared.
  await sheet.evaluate(async (el) => { await Promise.all(el.getAnimations().map((animation) => animation.finished)); });
  // Side by side, and one above the other on a phone. Both answers are in view without scrolling.
  const [a, b] = [(await now.boundingBox())!, (await finished.boundingBox())!];
  if (width < 640) expect(b.y).toBeGreaterThanOrEqual(a.y + a.height); else expect(b.x).toBeGreaterThanOrEqual(a.x + a.width);
  const put = sheet.getByRole('button', { name: 'Put it in the scene · free' }), leave = sheet.getByRole('button', { name: 'Leave it as it is' });
  for (const caption of [now.getByText('Plain shape, no 3D model'), finished.getByText('fills 60 %')]) await expect(caption).toBeInViewport({ ratio: 1 });
  for (const button of [put, leave]) await expect(button).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  const axe = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await shot(page, `finish-compare-${width}`);

  await leave.click();
  await expect(sheet).toHaveCount(0);
  await expect(canvases).toHaveCount(resting);
  await expect(compare(page)).toBeFocused();
  expect(await plinth()).toEqual(before);

  await compare(page).click();
  await put.click();
  await expect(said).toContainText('The finished object is in the scene.');
  await expect(said).toBeFocused();
  expect(await plinth()).toEqual({ ...before, asset: model, status: 'draft', provenance: 'visual only' });
  // Only the request that puts it in, beside the size the page reads from a loaded model.
  expect(posts.filter((p) => !p.endsWith('/measure'))).toEqual([`/api/jobs/${job}/choose`]);
  const jobs = await (await context.request.get(`${path}/dress/jobs`)).json() as { jobs: unknown[]; creditsSpent: number };
  expect(jobs).toMatchObject({ jobs: [{ id: job }], creditsSpent: 0 });
  await shot(page, `finish-placed-${width}`);
  await sheet.getByRole('button', { name: 'Close' }).first().click();
  await expect(canvases).toHaveCount(resting);
  await page.getByRole('button', { name: 'Look again or undo' }).click();
  await sheet.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(said).toContainText('Undone. What was there before is back.');
  expect(await plinth()).toEqual({ ...before, provenance: 'visual only' });
  expect(failures).toEqual([]);
});

for (const width of [1440, 390]) test(`Renders opens the comparison once, and says when the object has gone, at ${width}`, async ({ page, context }) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const { path, job, read, posts, failures, sheet, said } = await setup(page, context, `finish-renders-${width}`);
  const before = await read(), studio = new URL(page.url()).pathname;
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.goto('/queue');
  const link = page.getByRole('link', { name: 'Compare with the scene: Plinth · 3D object' });
  await link.scrollIntoViewIfNeeded();
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await shot(page, `finish-renders-${width}`);
  await link.click();
  await expect(said).toContainText('Nothing has changed yet.');
  await expect(said).toBeFocused();
  await expect(page).toHaveURL(studio);
  await shot(page, `finish-from-renders-${width}`);
  // A reload shows the scene alone, and Back goes to Renders.
  await page.reload();
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect(sheet).toHaveCount(0);
  await page.goBack();
  await expect(link).toBeVisible();
  expect(await read()).toEqual(before);
  expect(posts).toEqual([]);

  // Removed since this page was read: the link stays until the next reading, and the Studio says so.
  const removed = await context.request.post(`${path}/ops`, { data: { baseRevision: before.revision, ops: [{ type: 'remove', id: 'plinth' }] } });
  expect(removed.status()).toBe(200);
  await page.goto(`${studio}?finish=${job}`);
  await expect(page.getByRole('dialog', { name: 'Finished object' })).toContainText('This object is no longer in the scene, so there is nothing to compare.');
  await page.goto(`${studio}?finish=not-a-job`);
  await expect(page.getByTestId('toast-description')).toContainText('That finished result is no longer there');
  await expect(page).toHaveURL(studio);
  await page.goto('/queue');
  await expect(page.getByTestId('finished-card')).toBeVisible();
  await expect(page.getByRole('link', { name: /^Compare with the scene/ })).toHaveCount(0);
  expect(failures).toEqual([]);
});

test('the full workspace compares a candidate, and a model that is missing or 3D that is lost leaves words and the choice', async ({ page, context }) => {
  // Its own account: the four cases before it use up most of the 100 requests a minute.
  const { plinth, sheet, said, model, failures } = await setup(page, context, 'finish-compare-full');
  await pickObject(page, 'Plinth');
  // Precision has it as well as the bar on the scene.
  await expect(sizePanel(page, 'Plinth').getByTestId('finished-note')).toBeVisible();
  await closeSizes(page, 'Plinth');
  await expect(page.getByRole('toolbar', { name: 'Plinth' }).getByTestId('finished-note')).toBeVisible();
  await shot(page, 'finish-bar');
  await toAdvanced(page);
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  const candidates = page.getByRole('region', { name: 'Candidates' });
  await candidates.scrollIntoViewIfNeeded();
  await shot(page, 'finish-candidates');
  const file = '**/api/assets/**';
  await page.route(file, (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }));
  await compare(page).click();
  const finished = sheet.getByRole('region', { name: 'Finished, not in the scene yet' }), now = sheet.getByRole('region', { name: 'In the scene now' });
  await expect(finished).toContainText('The 3D model could not be loaded: model file is missing.');
  await now.locator('canvas').evaluate((canvas: HTMLCanvasElement) => (canvas.getContext('webgl2') ?? canvas.getContext('webgl'))!.getExtension('WEBGL_lose_context')!.loseContext());
  await expect(now).toContainText('3D is not available here right now.');
  await shot(page, 'finish-fallback');
  await page.unroute(file);
  await finished.getByRole('button', { name: 'Try again' }).click();
  await now.getByRole('button', { name: 'Try again' }).click();
  await expect(finished).toContainText('fills 60 % of the box');
  await expect(now.locator('canvas')).toBeVisible();

  // Offline nothing is claimed, and the next press puts it in once.
  await context.setOffline(true);
  await sheet.getByRole('button', { name: 'Put it in the scene · free' }).click();
  await expect(sheet.getByRole('alert')).toContainText('Scenographist could not be reached.');
  await context.setOffline(false);
  await sheet.getByRole('button', { name: 'Put it in the scene · free' }).click();
  await expect(said).toContainText('The finished object is in the scene.');
  expect((await plinth()).asset).toBe(model);
  await sheet.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(said).toContainText('Undone.');
  expect(await plinth()).toMatchObject({ asset: null, status: 'blockout' });
  expect(failures).toEqual([]);
});
