import { createHash } from 'node:crypto';
import { expect, test, type APIResponse } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import type { Scene } from '../../shared/scene';
import { publicRelease, releasePair } from '../../shared/release';
import type { Take } from '../../shared/takes';
import { experienceOf } from '../../shared/lens/experience/saved';
import { PLAYBACK_SETTINGS_KEY } from '../../shared/playback/score';
import { apertureVolume, exhibitionBounds, exhibitionTitle, seedExhibition, stopIds } from '../fixtures/experience/second-revision';
import { fixtureOwner } from './fixture-auth';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });

const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const paths = {
  engine: 'engine/scene.glb',
  previs: 'previs/cameras.usda',
  stage: 'stage/rig.mvr',
  bim: 'bim/scene.ifc',
} as const;

async function payload<T>(reply: APIResponse, status = 200): Promise<T> {
  const body = await reply.text();
  expect(reply.status(), body).toBe(status);
  return JSON.parse(body) as T;
}

test('Guided aperture revision survives undo, review and four frozen handoffs', async ({ page, context, browser, baseURL }, testInfo) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'second-revision');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', {
    data: { title: exhibitionTitle, category: 'stage-design', chatType: 'concept' },
  }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, {
    data: { title: exhibitionTitle, bounds: exhibitionBounds },
  }), 201);
  await payload(await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: seedExhibition() } }));
  const read = () => api.get(`/api/scenes/${scene.id}`).then(reply => payload<Scene>(reply));
  const freeze = (name: string) => api.post(`/api/scenes/${scene.id}/takes`, { data: { name } }).then(reply => payload<Take>(reply, 201));
  const readTake = (id: string) => api.get(`/api/takes/${id}`).then(reply => payload<Take>(reply));
  const width = (value: Pick<Scene, 'objects'>) => value.objects.find(object => object.id === 'opening')!.size.width;
  const a = await freeze('A');
  const original = (await readTake(a.id)).snapshot!;
  const aDigest = hash(JSON.stringify(original));
  expect(apertureVolume(width(original))).toBeCloseTo(.300, 12);

  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
  await expect(page.locator('[data-testid="guided-scene"] canvas')).toHaveCount(1);
  const row = page.getByRole('listbox', { name: 'Scene objects' }).getByRole('option', { name: 'Display aperture', exact: true });
  await row.focus();
  await page.keyboard.press('Enter');
  const length = page.getByRole('complementary', { name: 'Display aperture size and position' }).getByLabel('Length', { exact: true });
  await expect(length).toBeFocused();
  await length.fill('2.2');
  await length.press('Enter');
  await expect.poll(async () => width(await read())).toBe(2.2);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name: 'Advanced', exact: true }).click();
  await page.getByRole('button', { name: 'Undo scene edit' }).click();
  await expect.poll(async () => width(await read())).toBe(2);
  await page.getByRole('button', { name: 'Redo scene edit' }).click();
  await expect.poll(async () => width(await read())).toBe(2.2);
  const b = await freeze('B');
  const revised = (await readTake(b.id)).snapshot!;
  expect(b.id).not.toBe(a.id);
  expect(apertureVolume(width(revised))).toBeCloseTo(.270, 12);
  expect(revised.objects.map(object => object.id)).toEqual(original.objects.map(object => object.id));
  for (const object of revised.objects) {
    const prior = original.objects.find(item => item.id === object.id)!;
    expect(object).toEqual(object.id === 'opening' ? { ...prior, size: { ...prior.size, width: 2.2 } } : prior);
  }
  expect(experienceOf(revised)).toEqual(experienceOf(original));
  expect(experienceOf(revised)?.routes[0].stopIds).toEqual(stopIds);
  expect(revised.settings[PLAYBACK_SETTINGS_KEY]).toEqual(original.settings[PLAYBACK_SETTINGS_KEY]);
  await page.reload();
  await expect(page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name: 'Advanced', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(width(await read())).toBe(2.2);
  await page.getByRole('button', { name: 'Rehearsal', exact: true }).click();
  const dock = page.getByTestId('rehearsal-dock');
  await dock.getByRole('combobox', { name: 'Stop' }).selectOption(stopIds[3]);
  await dock.getByRole('button', { name: 'Play', exact: true }).press('Enter');
  await expect(dock.getByTestId('rehearsal-status')).toContainText('Holding for Go at Gallery reveal on return');
  // Go sits with the cue details, which start closed.
  await dock.getByRole('button', { name: 'Timing and cue details' }).click();
  await dock.getByRole('button', { name: 'Go', exact: true }).press('Enter');
  await expect(dock.getByRole('table', { name: 'Cue sheet' })).toContainText('reveal-cue');

  const reviewLink = async (takeId: string) => payload<{ link: { id: string }; token: string }>(await api.post(`/api/scenes/${scene.id}/review-links`, { data: { takeId, access: 'comment' } }), 201);
  const reviewer = await browser.newContext({ baseURL });
  try {
    const originalLink = await reviewLink(a.id), revisedLink = await reviewLink(b.id);
    const decision = async (token: string, value: string) => payload(
      await reviewer.request.post(`/api/review/${token}/decision`, {
        data: { decision: value, reviewerName: 'Fixture reviewer', ...(value === 'changes_requested' ? { note: 'Check the return visit.' } : {}) },
      }), 201);
    for (const [link, take, expectedWidth] of [[originalLink, a, 2], [revisedLink, b, 2.2]] as const) {
      const view = await payload<{ link: { takeId: string }; scene: Scene }>(await reviewer.request.get(`/api/review/${link.token}`));
      expect(view.link.takeId).toBe(take.id);
      expect(view.scene.revision).toBe(take.sceneRevision);
      expect(width(view.scene)).toBe(expectedWidth);
    }
    await decision(revisedLink.token, 'changes_requested');
    await decision(originalLink.token, 'approved');
    const details = await payload<{ decisions: unknown[] }>(await api.get(`/api/scenes/${scene.id}/review`));
    expect(details.decisions).toEqual(expect.arrayContaining([
      expect.objectContaining({ linkId: originalLink.link.id, decision: 'approved' }),
      expect.objectContaining({ linkId: revisedLink.link.id, decision: 'changes_requested' }),
    ]));
  } finally { await reviewer.close(); }

  // Queue, R2 and the archive endpoint are the normal export path. The
  // semantic checks below are local readback, independent of the UI's status.
  const artifacts = [];
  for (const [kind, primary] of Object.entries(paths)) {
    const { id } = await payload<{ id: string }>(await api.post(`/api/scenes/${scene.id}/exports`, {
      data: { kind, options: { takeId: b.id, ...(kind === 'stage' ? { mvrHierarchy: 'flat' } : kind === 'engine' ? { target: 'godot4' } : {}) } },
    }), 202);
    await expect.poll(async () => (await payload<{ status: string }>(await api.get('/api/exports/' + id))).status, { timeout: 30_000 }).toBe('succeeded');
    const readiness = await payload<{ source: { take: unknown; revision: number }; warnings: string[] }>(await api.get('/api/exports/' + id + '/readiness'));
    expect(readiness.source).toMatchObject({ take: { id: b.id, name: 'B' }, revision: b.sceneRevision });
    const archive = await api.get('/api/exports/' + id + '/archive');
    expect(archive.status()).toBe(200);
    const bytes = await archive.body();
    const files = unzipSync(bytes);
    expect(files[primary]?.byteLength, primary).toBeGreaterThan(0);
    if (kind === 'engine') {
      const glb = Buffer.from(files[primary]);
      const model = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
      expect(model.extras).toMatchObject({ sceneId: scene.id, revision: b.sceneRevision, units: 'metres' });
      expect(model.nodes.some((node: { extras?: { id?: string } }) => node.extras?.id === 'display-frame')).toBe(true);
    }
    if (kind === 'previs') expect(strFromU8(files[primary])).toContain('string scenographist:id = "cam-1"');
    if (kind === 'stage') {
      const rig = unzipSync(files[primary]);
      expect(strFromU8(rig['GeneralSceneDescription.xml'])).toContain('Gallery key');
      expect(Object.keys(rig).some(path => path.endsWith('.gdtf'))).toBe(true);
    }
    if (kind === 'bim') {
      expect(strFromU8(files[primary])).toContain('IFC4');
      const schedule = strFromU8(files['bim/opening-schedule.csv']);
      expect(schedule).toMatch(/Display aperture[^\n]*2\.2/);
    }
    const plan = JSON.parse(strFromU8(files['experience/plan.json']));
    expect(plan.routes[0].stopIds).toEqual(stopIds);
    artifacts.push({ kind, revision: b.sceneRevision, sha256: hash(bytes), primary, entries: Object.keys(files).length, warnings: readiness.warnings });
    await testInfo.attach(`${kind}-B.zip`, { body: bytes, contentType: 'application/zip' });
  }
  expect(hash(JSON.stringify((await readTake(a.id)).snapshot))).toBe(aDigest);
  expect(await payload(await api.get(`/api/scenes/${scene.id}/jobs`))).toBeNull();
  const frontend = await payload<{ release: unknown }>(await api.get('/release.json'));
  const backend = await payload<{ release: unknown }>(await api.get('/api/release'));
  const release = releasePair(publicRelease(frontend.release, 'frontend'), publicRelease(backend.release, 'api'));
  await testInfo.attach('second-revision-local', { body: JSON.stringify({
    scope: 'local', browser: browser.version(), release, a: { revision: a.sceneRevision, digest: aDigest },
    b: { revision: b.sceneRevision, digest: hash(JSON.stringify(revised)) },
    volumeM3: { a: .300, b: .270 }, stopIds, artifacts,
  }, null, 2), contentType: 'application/json' });
});
