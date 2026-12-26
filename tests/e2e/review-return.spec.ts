import AxeBuilder from '@axe-core/playwright';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene } from '../../shared/scene';

// #561: a returned file is compared with the published take and the scene as it is now.
// Synthetic fixture: no editor, provider or paid call is involved.
const plinth = (id: string, x: number) => ({ id, name: 'Bench', kind: 'box', group: 'set', role: 'prop', parentId: null, params: {}, position: { x, y: 0.45, z: 0 }, size: { width: 1, depth: 1, height: 0.9 }, rotation: { x: 0, y: 0, z: 0 }, asset: null, material: null, notes: null, visible: true, locked: false, status: 'blockout' });
const float32 = (v: { x: number; y: number; z: number }) => ({ x: Math.fround(v.x), y: Math.fround(v.y), z: Math.fround(v.z) });

async function prepare(context: BrowserContext) {
  await fixtureOwner(context, 'review-return');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Return review', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Two benches', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  const write = async (ops: unknown[]) => expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: (await read()).revision, ops } })).status()).toBe(200);
  await write([{ type: 'add', object: plinth('left', -2) }, { type: 'add', object: plinth('right', 2) }, { type: 'add', object: plinth('spare', 5) }]);
  const take = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Sent out' } })).json() as { id: string };
  const { id } = await (await api.post(`/api/scenes/${scene.id}/exports`, { data: { kind: 'engine', options: { takeId: take.id } } })).json();
  await expect.poll(async () => (await (await api.get(`/api/exports/${id}`)).json()).status, { timeout: 30_000 }).toBe('succeeded');
  const published = await api.post(`/api/takes/${take.id}/publication`, { data: {} });
  expect(published.status()).toBe(201);
  const { digest } = await published.json();
  // Local work after the take: only the left bench moves.
  await write([{ type: 'move', id: 'left', position: { x: -4, y: 0.45, z: 0 } }]);
  const row = (id: string | null, properties: object) => ({ action: 'observe', sourceId: id, occurrenceId: id, properties });
  const returned = {
    format: 'scenographist.external-return/1', sentDigest: digest, mode: 'editable', frame: 'metres-y-up-right-xyz',
    objects: [
      // Untouched in the other editor: only 32-bit float noise. The local move must survive.
      row('left', { name: 'Bench', position_m: float32({ x: -2, y: 0.45, z: 0 }) }),
      row('right', { name: 'Bench, stage left', position_m: float32({ x: 3, y: 0.45, z: 0 }) }),
      row(null, { name: 'Bench without an ID' }),
    ],
  };
  return { scene, read, returned };
}

async function openReview(page: Page, sceneId: string, returned: unknown) {
  await page.goto(`/studio/${sceneId}`);
  await page.getByRole('button', { name: /^Takes/ }).first().click();
  const take = page.getByRole('list', { name: 'Take tree' }).getByRole('listitem').filter({ hasText: 'Sent out' });
  await take.getByRole('button', { name: 'Review return…' }).click();
  const review = page.getByRole('region', { name: /^Review a return for Take/ });
  const chooser = page.waitForEvent('filechooser');
  await review.getByRole('button', { name: 'Choose return file…' }).press('Enter');
  await (await chooser).setFiles({ name: 'return.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(returned)) });
  await expect(review.getByRole('status').filter({ hasText: 'can be accepted' })).toContainText('2 can be accepted · 0 changed in both · 1 changed here only · 1 held');
  return review;
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`reviews, applies and undoes a returned file at ${width}x${height}`, async ({ page, context }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height });
    const { scene, read, returned } = await prepare(context);
    const before = await read();
    const review = await openReview(page, scene.id, returned);
    expect((await read()).revision).toBe(before.revision);

    // What is shown is what would be written: no float noise.
    await expect(review.getByRole('article', { name: /\(right\)/ }).getByRole('group', { name: 'Position' })).toContainText('Returnedx 3 m, y 0.45 m, z 0 m');
    await expect(review.getByRole('article', { name: /\(left\)/ }).getByRole('group', { name: 'Position' })).toContainText('Changed here · kept');
    // Keyboard only: accept one value, match the lost row, accept its name, apply.
    const right = review.getByRole('article', { name: /\(right\)/ });
    await right.getByRole('group', { name: 'Position' }).getByRole('button', { name: 'Accept returned' }).press('Space');
    await review.getByLabel(/^Match to/).selectOption('spare');
    await review.getByRole('article', { name: /\(spare\)/ }).getByRole('button', { name: 'Accept returned' }).press('Enter');

    const panel = page.getByRole('dialog', { name: 'Takes' });
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    const axe = await new AxeBuilder({ page }).include('section[aria-labelledby]').analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
    await right.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`review-return-${width}.png`) });

    await review.getByRole('button', { name: 'Apply 2 to the scene' }).press('Enter');
    const result = review.getByRole('status').filter({ hasText: 'Applied 2 changes' });
    await expect(result).toBeFocused();
    const after = await read();
    const at = (s: Scene, id: string) => s.objects.find((o) => o.id === id)!;
    expect(after.revision).toBe(before.revision + 1);
    expect(at(after, 'left')).toEqual(at(before, 'left'));
    expect(at(after, 'right')).toEqual({ ...at(before, 'right'), position: { x: 3, y: 0.45, z: 0 } });
    expect(at(after, 'spare')).toEqual({ ...at(before, 'spare'), name: 'Bench without an ID' });

    await review.getByRole('button', { name: 'Undo these changes' }).press('Enter');
    await expect(review.getByText(/^Undone/)).toBeVisible();
    expect((await read()).objects).toEqual(before.objects);
  });
}
