import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { experienceOp, experienceOf } from '../../shared/lens/experience/saved';
import { threeRoomScene } from '../fixtures/playback/three-room';
import { installEmulatedHeadset, type EmulatedHeadset } from '../fixtures/xr/browser-headset';

const difference = (a: number[], b: number[]) => a.reduce((n, v, i) => n + (Math.abs(v - b[i]) > 12 ? 1 : 0), 0);
const set = (page: Page, change: Partial<EmulatedHeadset>) =>
  page.evaluate((next) => { Object.assign((window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset, next); }, change);
/** What each eye saw a few frames after the last change. */
async function look(page: Page) {
  const headset = () => page.evaluate(() => (window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset.frames);
  const from = await headset();
  await expect.poll(headset, { timeout: 20_000 }).toBeGreaterThan(from + 4);
  return page.evaluate(() => (window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset.eyes());
}
const select = (page: Page) => page.evaluate(() => (window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset.select());

test('a shared review opens in an emulated headset, moves by its own stops and returns to the same stop', async ({ context, browser, baseURL }, info) => {
  test.setTimeout(180_000);
  await fixtureOwner(context, 'review-vr');
  const api = context.request;
  const fixture = threeRoomScene();
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic VR review', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Three-room exhibition', bounds: fixture.bounds } })).json();
  const box = (id: string, x: number, z: number, height: number) => ({ type: 'add', object: { id, name: id, kind: 'box', group: 'set', role: '', parentId: null, params: {},
    position: { x, y: height / 2, z }, size: { width: 0.6, height, depth: 0.6 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } });
  const setup = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [
    box('near-plinth', 1.8, -0.9, 1.2), box('far-column', 6, 1.5, 3), experienceOp(experienceOf(fixture)!),
  ] } });
  expect(setup.status(), await setup.text()).toBe(200);
  const take = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Exhibition walk' } })).json();
  const link = await (await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view', takeId: take.id } })).json();

  const reviewer = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  try {
    await reviewer.addInitScript(installEmulatedHeadset);
    const page = await reviewer.newPage();
    const writes: string[] = [], errors: string[] = [];
    page.on('request', (request) => { if (request.method() !== 'GET') writes.push(request.url()); });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(link.path);
    const visit = page.locator('[data-review-stop="stop-b"]');
    await visit.click();
    await page.getByText('Headset review', { exact: true }).click();
    const vr = page.getByTestId('vr-entry');
    const enter = vr.getByRole('button', { name: 'Enter VR' });

    // Refused at the browser's own prompt: nothing changes and focus stays put.
    await set(page, { refuse: true });
    await enter.click();
    await expect(vr.getByTestId('vr-message')).toContainText('the desktop review is unchanged');
    await expect(enter).toBeFocused();
    await set(page, { refuse: false });

    await vr.getByLabel('Standing').check();
    await enter.click();
    await expect(vr.getByTestId('vr-message')).toHaveText('In VR');
    // From stop B, facing room C: both eyes see the scene, from slightly different places.
    const start = await look(page);
    writeFileSync(info.outputPath('vr-start.png'), Buffer.from(await page.evaluate(() => (window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset.png()), 'base64'));
    expect(new Set(start.left).size).toBeGreaterThan(5);
    expect(new Set(start.right).size).toBeGreaterThan(5);
    expect(difference(start.left, start.right)).toBeGreaterThan(3);

    // One turn per push of the stick.
    await set(page, { stick: 1 });
    const turned = await look(page);
    expect(difference(start.left, turned.left)).toBeGreaterThan(20);
    expect(difference(turned.left, (await look(page)).left)).toBeLessThan(5);
    await set(page, { stick: 0 });
    await look(page);
    await set(page, { stick: -1 });
    expect(difference(start.left, (await look(page)).left)).toBeLessThan(5);
    await set(page, { stick: 0 });

    // Pointing at the wall of the world moves nothing; pointing at open floor does.
    await set(page, { hand: { x: 0.2, y: 1.2, z: -0.2, yaw: 0, pitch: 0.02 } });
    const before = await look(page);
    await select(page);
    expect(difference(before.left, (await look(page)).left)).toBeLessThan(5);
    await set(page, { hand: { x: 0.2, y: 1.2, z: -0.2, yaw: 0, pitch: 0.6 } });
    await look(page);
    await select(page);
    const moved = await look(page);
    writeFileSync(info.outputPath('vr-moved.png'), Buffer.from(await page.evaluate(() => (window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset.png()), 'base64'));
    expect(difference(before.left, moved.left)).toBeGreaterThan(20);

    // The Exit panel hangs low on the left of the first view: point at it and select.
    await set(page, { hand: { x: -0.55, y: 1.15, z: -0.2, yaw: 0, pitch: 0 } });
    await look(page);
    await select(page);
    await expect(vr.getByTestId('vr-message')).toContainText('Back in the desktop review of take');
    await expect(enter).toBeFocused();
    await expect(visit).toHaveAttribute('aria-current', 'step');

    // The screen draws again, and a second visit works.
    const viewport = page.getByRole('group', { name: 'Scene viewport', exact: true });
    const canvas = viewport.locator('canvas');
    const shown = await canvas.boundingBox();
    const host = await viewport.boundingBox();
    expect(Math.abs(shown!.width - host!.width)).toBeLessThan(3);
    await enter.click();
    await expect(vr.getByTestId('vr-message')).toHaveText('In VR');
    expect(difference(start.left, (await look(page)).left)).toBeLessThan(5);
    await vr.getByRole('button', { name: 'Exit VR' }).click();
    await expect(enter).toBeFocused();

    // Losing the graphics context leaves nothing to draw, so the session ends by itself.
    await enter.click();
    await expect(vr.getByTestId('vr-message')).toHaveText('In VR');
    await look(page);
    await canvas.evaluate((element: HTMLCanvasElement) => element.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
    await expect(vr.getByTestId('vr-message')).not.toHaveText('In VR');
    await expect(enter).toBeVisible();

    expect(await page.evaluate(() => { const h = (window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset; return [h.sessions, h.ended]; })).toEqual([3, 3]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await reviewer.close();
  }
});
