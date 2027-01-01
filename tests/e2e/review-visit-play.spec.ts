import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext } from '@playwright/test';
import type { Scene } from '../../shared/scene';
import { experienceOp } from '../../shared/lens/experience/saved';
import { PLAYBACK_SETTINGS_KEY, type Score } from '../../shared/playback/score';
import { seconds } from '../../shared/playback/ticks';
import { avObjects } from '../fixtures/experience/av';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { localD1 } from './admin-fixture';
import { fixtureOwner } from './fixture-auth';

// A client plays the visit as captions on a review link. Synthetic data only; real local Worker and D1.
const stops = ['stop-arrival', 'stop-immersive', 'stop-return'];
const labels = ['Doors open', 'Light rises on the long table', 'Back to the hall'];
const notes = ['Eyes settle in low light', 'The table comes out of the dark', 'The way out is clear'];

/** A frozen take whose visit can play, and how to change its scene afterwards. */
async function frozenVisit(api: APIRequestContext) {
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic visit review', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic harbour', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const objects = avObjects().map(({ provenance: _provenance, ...object }) => object);
  const score = (names: string[]): Score => ({ version: 1, frameRate: { num: 25, den: 1 }, durationTicks: seconds(8), loop: null,
    tracks: [{ id: 't', target: { kind: 'object', id: objects[0].id }, param: 'level', base: 0 }],
    cues: stops.map((stopId, i) => ({ id: `cue-${i}`, label: names[i], order: i, stopId, trigger: { type: 'time', at: seconds(i * 3) }, changes: [{ trackId: 't', curve: 'step', points: [{ at: 0, value: 1 }] }] })) });
  const plan = savedPreset(scene);
  plan.routes[0].beats = stops.map((stopId, i) => ({ stopId, intent: notes[i], viewpoint: 'Facing the hall', reveal: 'hold', durationTicks: null, cueId: `cue-${i}`, skipToStopId: null, stepFreeAlternative: null }));
  const save = async (ops: unknown[]) => {
    const { revision } = await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
    const saved = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: revision, ops } });
    expect(saved.status(), await saved.text()).toBe(200);
  };
  await save([...objects.map((object) => ({ type: 'add', object })), experienceOp(plan), { type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score(labels) }]);
  const take = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Take for the client' } })).json();
  return { scene, score, save, take };
}

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]])
  test(`a client plays the visit of a frozen take at ${width}px`, async ({ browser, context, baseURL }, info) => {
    test.setTimeout(120_000);
    await fixtureOwner(context, `review-visit-${width}`);
    const api = context.request;
    const { scene, score, save, take } = await frozenVisit(api);
    const link = await (await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view', takeId: take.id } })).json();
    // Written after the take was frozen: the client must never see it.
    await save([{ type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score(['Later one', 'Later two', 'Later three']) }]);
    const later = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Later take' } })).json();
    const revised = await (await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view', takeId: later.id } })).json();

    const reviewer = await browser.newContext({ baseURL, viewport: { width, height }, reducedMotion: 'reduce' });
    try {
      const page = await reviewer.newPage();
      const settled = async (name: string) => {
        expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }))).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await info.attach(name, { body: await page.screenshot({ path: info.outputPath(`${name}.png`) }), contentType: 'image/png' });
      };
      const visit = page.getByTestId('review-visit'), text = page.getByTestId('guided-caption-text'), time = page.getByTestId('guided-visit-time');
      const stop = (id: string) => page.locator(`[data-review-stop="${id}"]`);
      await page.goto(link.path);
      const summary = visit.getByText('Play the visit as captions', { exact: true });
      await expect(summary).toBeVisible();
      if (width < 768) {
        await expect(text).toBeHidden();
        await settled(`review-visit-folded-${width}`);
        await summary.focus();
        await page.keyboard.press('Enter');
      }
      await expect(visit).toContainText('Captions only. The light and sound do not change on this page.');
      await expect(text).toContainText(labels[0]);
      const asked: string[] = [];
      page.on('request', (r) => { if (r.url().includes('/api/')) asked.push(`${r.method()} ${new URL(r.url()).pathname}`); });

      await visit.getByRole('button', { name: 'Play visit' }).click();
      await expect(text).toContainText(labels[1], { timeout: 8000 });
      await expect(stop('stop-immersive')).toHaveAttribute('aria-current', 'step');
      await expect(page.getByTestId('review-visit-announcer')).toContainText(labels[1]);
      // Choosing a stop pauses the visit and keeps its place.
      await stop('stop-arrival').click();
      await expect(visit.getByRole('status')).toHaveText('Paused, because you chose another view.');
      const paused = await time.textContent();
      await page.waitForTimeout(1300);
      await expect(time).toHaveText(paused!);
      await expect(stop('stop-arrival')).toHaveAttribute('aria-current', 'step');
      await settled(`review-visit-${width}`);
      const view = (await page.getByLabel('Scene viewport', { exact: true }).boundingBox())!;
      expect(view.height).toBeGreaterThan(width < 768 ? 120 : 200);

      await page.keyboard.press(']');
      await expect(text).toContainText(labels[2]);
      await expect(stop('stop-return')).toHaveAttribute('aria-current', 'step');
      await visit.getByRole('button', { name: 'Play visit' }).click();
      await expect(visit.getByRole('button', { name: 'Play again' })).toBeVisible({ timeout: 6000 });
      expect(asked).toEqual([]);

      // Not offered while two takes are compared; the later take's captions never appear.
      await page.getByText('Compare a revised take', { exact: true }).click();
      await page.getByLabel('Revised take review link', { exact: true }).fill(revised.path);
      await page.getByRole('button', { name: 'Compare take', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Take comparison' })).toBeVisible();
      await expect(visit).toBeHidden();
      await page.getByRole('button', { name: 'Return to source take', exact: true }).click();
      await expect(visit).toBeVisible();
      await expect(text).toContainText(labels[2]);
      await expect(page.locator('body')).not.toContainText('Later one');

      // A phone held sideways: folded, and opening it pushes neither the player nor the last row off the page.
      if (width === 1024) {
        await page.setViewportSize({ width: 844, height: 390 });
        await expect(text).toBeHidden();
        expect((await page.getByLabel('Scene viewport', { exact: true }).boundingBox())!.height).toBeGreaterThan(80);
        await summary.click();
        await visit.getByRole('button', { name: 'Play again' }).click();
        await expect(visit.getByRole('button', { name: 'Pause visit' })).toBeVisible();
        // The scene does not lie over the captions.
        expect(await text.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + 10, r.y + r.height / 2)); })).toBe(true);
        const last = (await page.getByRole('region', { name: 'Decision' }).boundingBox())!;
        expect(last.y + last.height).toBeLessThanOrEqual(390.5);
        await settled('review-visit-sideways');
      }
    } finally {
      await reviewer.close();
    }
  });

// A phone browser's own bars leave less height than its screen has.
for (const [width, height] of [[390, 664], [360, 640]])
  test(`an open visit leaves the scene and its own heading usable at ${width}x${height}`, async ({ browser, context, baseURL }, info) => {
    test.setTimeout(120_000);
    await fixtureOwner(context, `review-visit-short-${width}`);
    const api = context.request;
    const { scene, take } = await frozenVisit(api);
    const { revision } = await (await api.get(`/api/scenes/${scene.id}/viewpoints?takeId=${take.id}`)).json();
    expect((await api.put(`/api/scenes/${scene.id}/viewpoints`, { data: { takeId: take.id, revision, viewpoints: [{ name: 'From the house', position: { x: 0, y: 2, z: 9 }, target: { x: 0, y: 1, z: 0 } }] } })).status()).toBe(200);
    const link = await (await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'comment', takeId: take.id } })).json();
    const reviewer = await browser.newContext({ baseURL, viewport: { width, height }, hasTouch: true, reducedMotion: 'reduce' });
    try {
      const page = await reviewer.newPage();
      await page.goto(link.path);
      const visit = page.getByTestId('review-visit'), text = page.getByTestId('guided-caption-text');
      const summary = visit.getByText('Play the visit as captions', { exact: true });
      const canvas = page.getByLabel('Scene viewport', { exact: true }).locator('canvas');
      await expect(canvas).toBeVisible();
      await summary.tap();
      await expect(text).toBeVisible();
      // The scene is drawn whole above the journey stops, not under or over them.
      const stopsAt = (await page.getByRole('navigation', { name: 'Journey walkthrough' }).boundingBox())!.y;
      await expect.poll(async () => { const box = (await canvas.boundingBox())!; return box.y + box.height; }).toBeLessThanOrEqual(stopsAt + 0.5);
      expect((await canvas.boundingBox())!.height).toBeGreaterThan(90);
      expect((await visit.boundingBox())!.height).toBeGreaterThan(100);
      for (const row of [page.locator(`[data-review-stop="${stops[0]}"]`), summary, page.locator('[data-review-viewpoint]')])
        expect(await row.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + 10, r.y + r.height / 2)); })).toBe(true);
      const last = (await page.getByRole('region', { name: 'Decision' }).boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(height + 0.5);
      await info.attach(`review-visit-short-${width}`, { body: await page.screenshot({ path: info.outputPath(`review-visit-short-${width}.png`) }), contentType: 'image/png' });
      await visit.getByRole('button', { name: 'Play visit' }).tap();
      await expect(visit.getByRole('button', { name: 'Pause visit' })).toBeVisible();
      await summary.tap();
      await expect(text).toBeHidden();
    } finally {
      await reviewer.close();
    }
  });

test('links sent before the release play the visit without stop notes; new links show them', async ({ browser, context, baseURL }, info) => {
  test.setTimeout(180_000);
  await fixtureOwner(context, 'review-visit-old');
  const api = context.request;
  const { scene, take } = await frozenVisit(api);
  for (const access of ['view', 'comment']) for (const old of [false, true]) {
    const made = await (await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access, takeId: take.id } })).json();
    // What the migration stores for a link that exists when it runs.
    if (old) await localD1(`UPDATE review_links SET full_captions = 0 WHERE id = '${made.link.id}'`);
    const reviewer = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    try {
      const page = await reviewer.newPage();
      const sent = page.waitForResponse((r) => r.url().endsWith(`/api/review/${made.token}`) && r.ok());
      await page.goto(made.path);
      const body = await (await sent).text();
      const visit = page.getByTestId('review-visit'), text = page.getByTestId('guided-caption-text');
      await expect(text).toContainText('Stop 1');
      for (const note of notes) expect(body.includes(note)).toBe(!old);
      await visit.getByRole('button', { name: 'Play visit' }).click();
      await expect(text).toContainText('Cue 2 of 3', { timeout: 8000 });
      await expect(page.locator('[data-review-stop="stop-immersive"]')).toHaveAttribute('aria-current', 'step');
      if (old) await expect(page.locator('body')).not.toContainText(notes[1]);
      else await expect(text).toContainText(notes[1]);
      // A comment link named its cues before, in the form for a cue comment.
      const named = !old || access === 'comment';
      await expect(text).toContainText(named ? `Cue 2 of 3 · ${labels[1]}` : 'Cue 2 of 3Stop 2');
      expect(body.includes(labels[1])).toBe(named);
      if (access === 'comment') await expect(page.getByLabel('Cue to comment on').locator('option')).toContainText(['Choose a cue', ...labels]);
      const name = `review-visit-${old ? 'old' : 'new'}-${access}`;
      await info.attach(name, { body: await page.screenshot({ path: info.outputPath(`${name}.png`) }), contentType: 'image/png' });
    } finally {
      await reviewer.close();
    }
  }
});

test('the share sheet says when clients will see stop notes', async ({ page, context }, info) => {
  await fixtureOwner(context, 'review-visit-old');
  const { scene } = await frozenVisit(context.request);
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto(`/projects/${scene.projectId}`);
    await expect(page.getByRole('heading', { name: 'Synthetic visit review' }).first()).toBeVisible();
    await page.keyboard.press('Control+Shift+S');
    await expect(page.getByTestId('share-stop-notes')).toHaveText('Clients will see the notes written for the stops in this take.');
    await info.attach(`share-stop-notes-${width}`, { body: await page.screenshot({ path: info.outputPath(`share-stop-notes-${width}.png`) }), contentType: 'image/png' });
  }
});
