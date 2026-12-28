import { createHash } from 'node:crypto';
import { expect, test, type APIResponse } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { Q1_FIXTURE } from '../../shared/acceptance/q1-fixture';
import { experienceOf } from '../../shared/lens/experience/saved';
import { sampleOf } from '../../shared/playback/q1-trace';
import { PLAYBACK_SETTINGS_KEY, type Score } from '../../shared/playback/score';
import { ticksToFrames } from '../../shared/playback/ticks';
import type { Scene } from '../../shared/scene';
import { SOUND_KEY } from '../../shared/sound/layout';
import type { Take } from '../../shared/takes';
import { emitterPosition, seedFullExhibition, transitionScore } from '../fixtures/experience/full-second-revision';
import { apertureVolume, exhibitionBounds, exhibitionTitle, stopIds } from '../fixtures/experience/second-revision';
import { fixtureOwner } from './fixture-auth';

// #150's whole A/B change, made by hand in Studio: aperture, route, emitter, cue.
// second-revision.spec.ts covers the aperture alone, with undo and review.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });

const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
/** The rule docs/handoff-packages.md gives a receiver for the snapshot's digest, written without the exporter's code. */
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, inner]) => [key, sorted(inner)])) : value;
const snapshotDigest = (snapshot: unknown) => hash(JSON.stringify(sorted(snapshot)));
const cueId = Q1_FIXTURE.transition.cue;
const revisedStops = [stopIds[0], stopIds[2], stopIds[1], stopIds[3]];
const primary = { engine: 'engine/scene.glb', previs: 'previs/cameras.usda', stage: 'stage/rig.mvr', bim: 'bim/scene.ifc' } as const;

// The page and this test share one account's 100 requests a minute. Asking faster than
// this spent 101 in 33 s, so the last read was sometimes refused (429).
const onceASecond = { timeout: 30_000, intervals: [1_000] };

async function payload<T>(reply: APIResponse, status = 200): Promise<T> {
  const body = await reply.text();
  expect(reply.status(), body).toBe(status);
  return JSON.parse(body) as T;
}

test('Take B widens the aperture, reorders the route, moves the emitter and shifts the cue one second', async ({ page, context }, testInfo) => {
  test.setTimeout(150_000);
  await fixtureOwner(context, 'full-second-revision');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: exhibitionTitle, category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: exhibitionTitle, bounds: exhibitionBounds } }), 201);
  await payload(await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: seedFullExhibition() } }));
  const read = () => api.get(`/api/scenes/${scene.id}`).then(reply => payload<Scene>(reply));
  const freeze = async (name: string) => {
    const take = await payload<Take>(await api.post(`/api/scenes/${scene.id}/takes`, { data: { name } }), 201);
    return payload<Take>(await api.get(`/api/takes/${take.id}`));
  };
  const objectOf = (value: Pick<Scene, 'objects'>, id: string) => value.objects.find(object => object.id === id)!;
  const cueAt = (value: Pick<Scene, 'settings'>) => {
    const trigger = (value.settings[PLAYBACK_SETTINGS_KEY] as Score).cues.find(cue => cue.id === cueId)!.trigger;
    if (trigger.type !== 'manual') throw new Error('The transition must stay a manual hold');
    return trigger.at;
  };
  const a = await freeze('A'), original = a.snapshot!, aDigest = hash(JSON.stringify(original));

  // Guided: the two spatial edits.
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
  const open = async (name: string) => {
    const row = page.getByRole('listbox', { name: 'Scene objects' }).getByRole('option', { name, exact: true });
    await row.focus();
    await page.keyboard.press('Enter');
    return page.getByRole('complementary', { name: `${name} size and position` });
  };
  const length = (await open('Display aperture')).getByLabel('Length', { exact: true });
  await length.fill('2.2');
  await length.press('Enter');
  await expect.poll(async () => objectOf(await read(), 'opening').size.width).toBe(2.2);
  await page.keyboard.press('Escape');
  await (await open('Audio speaker')).getByRole('button', { name: /^Move left/ }).press('Shift+ArrowLeft');
  await expect.poll(async () => objectOf(await read(), 'speaker').position.x).toBeCloseTo(4, 9);
  await page.keyboard.press('Escape');

  // Advanced: the journey and the cue.
  await page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name: 'Advanced', exact: true }).click();
  await page.locator(`[data-journey-stop="${stopIds[2]}"]`).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(async () => experienceOf(await read())?.routes[0].stopIds).toEqual(revisedStops);
  await page.getByRole('button', { name: 'Rehearsal', exact: true }).click();
  const dock = page.getByTestId('rehearsal-dock');
  await dock.getByRole('button', { name: 'Timing and cue details' }).click();
  await dock.getByRole('list', { name: 'Cues' }).getByRole('button').click();
  const time = dock.getByLabel('Cue time (timecode)');
  await expect(time).toHaveValue('00:00:01:00');
  await time.fill('00:00:02:00');
  await time.press('Enter');
  await dock.getByRole('button', { name: 'Save score' }).click();
  await expect.poll(async () => cueAt(await read())).toBe(cueAt(original) * 2);

  // Take B is exactly those four edits. Every identity and every other value is A's.
  const b = await freeze('B'), revised = b.snapshot!;
  expect(b.id).not.toBe(a.id);
  expect(apertureVolume(objectOf(original, 'opening').size.width)).toBeCloseTo(Number(Q1_FIXTURE.opening.volume.A), 12);
  expect(apertureVolume(objectOf(revised, 'opening').size.width)).toBeCloseTo(Number(Q1_FIXTURE.opening.volume.B), 12);
  expect(revised.objects.map(object => object.id)).toEqual(original.objects.map(object => object.id));
  for (const prior of original.objects) {
    const next = objectOf(revised, prior.id);
    if (prior.id === 'opening') expect(next).toEqual({ ...prior, size: { ...prior.size, width: 2.2 } });
    else if (prior.id === 'speaker') expect(next).toEqual({ ...prior, position: { ...prior.position, x: next.position.x } });
    else expect(next).toEqual(prior);
  }
  const from = emitterPosition(original), to = emitterPosition(revised);
  expect([to.x - from.x, to.y - from.y, to.z - from.z].map(value => Number(value.toFixed(9)))).toEqual([-1, 0, 0]);
  expect(revised.settings[SOUND_KEY]).toEqual(original.settings[SOUND_KEY]);
  const plan = experienceOf(original)!, zone = new Map(plan.routes[0].stopIds.map((id, index) => [id, plan.routes[0].zoneIds[index]]));
  expect(experienceOf(revised)).toEqual({ ...plan, routes: plan.routes.map((route, index) => index ? route : { ...route, stopIds: revisedStops, zoneIds: revisedStops.map(id => zone.get(id)) }) });
  expect(revised.settings[PLAYBACK_SETTINGS_KEY]).toEqual(transitionScore('B'));
  const rate = Q1_FIXTURE.transition.rate, hold = Q1_FIXTURE.transition.hold;
  const at = (value: Pick<Scene, 'settings'>) => ({ frame: ticksToFrames(cueAt(value), rate), sample: sampleOf(cueAt(value)) });
  expect(at(original)).toEqual({ frame: hold.A.frame, sample: hold.A.sample });
  expect(at(revised)).toEqual({ frame: hold.B.frame, sample: hold.B.sample });

  // The four packages come from B. Record what each one carries, including what it leaves out.
  const packages: { kind: string; sha256: string; files: string[]; route: true; cue: boolean; emitter: boolean; assumptions: string[] }[] = [];
  for (const [kind, file] of Object.entries(primary)) {
    const { id } = await payload<{ id: string }>(await api.post(`/api/scenes/${scene.id}/exports`, { data: { kind, options: { takeId: b.id, ...(kind === 'stage' ? { mvrHierarchy: 'flat' } : kind === 'engine' ? { target: 'godot4' } : {}) } } }), 202);
    await expect.poll(async () => (await payload<{ status: string }>(await api.get(`/api/exports/${id}`))).status, onceASecond).toBe('succeeded');
    const readiness = await payload<{ source: { take: unknown; revision: number }; assumptions: string[] }>(await api.get(`/api/exports/${id}/readiness`));
    expect(readiness.source).toMatchObject({ take: { id: b.id, name: 'B' }, revision: b.sceneRevision });
    const archive = await api.get(`/api/exports/${id}/archive`);
    expect(archive.status()).toBe(200);
    const bytes = await archive.body(), files = unzipSync(bytes);
    expect(files[file]?.byteLength, file).toBeGreaterThan(0);
    expect(JSON.parse(strFromU8(files['experience/plan.json'])).routes[0].stopIds, kind).toEqual(revisedStops);
    // Every package holds B's cue, 48 frames in, and the emitter where the speaker now stands.
    const timing = JSON.parse(strFromU8(files['timing/timing.json']));
    expect(timing.source, kind).toEqual({ sceneId: scene.id, takeId: b.id, sceneRevision: b.sceneRevision });
    expect([timing.score, timing.sound], kind).toEqual([revised.settings[PLAYBACK_SETTINGS_KEY], revised.settings[SOUND_KEY]]);
    expect(timing.worldPositions, kind).toEqual([{ emitterId: Q1_FIXTURE.emitters[0].id, state: 'placed', position: to }]);
    const sheet = strFromU8(files['timing/cue-sheet.csv']).split('\r\n')[1];
    expect(sheet, kind).toContain(`"00:00:02:00",${hold.B.frame},24,2,${cueAt(revised)},${hold.B.sample},`);
    expect(JSON.parse(strFromU8(files['package-info.json'])).source.snapshotSha256, kind).toBe(snapshotDigest(revised));
    // The MVR is itself a compressed archive, so read inside it as well.
    const entries = [...Object.values(files), ...(kind === 'stage' ? Object.values(unzipSync(files[file])) : [])];
    const mentions = (needle: string) => entries.some(entry => Buffer.from(entry).includes(needle));
    packages.push({ kind, sha256: hash(bytes), files: Object.keys(files).sort(), route: true, cue: mentions(cueId), emitter: mentions(Q1_FIXTURE.emitters[0].id), assumptions: readiness.assumptions });
    await testInfo.attach(`${kind}-B.zip`, { body: bytes, contentType: 'application/zip' });
  }
  // The same four from A, exported after B is the working scene, so a receiver can measure 2.00 m against 2.20 m.
  for (const [kind, file] of Object.entries(primary)) {
    const { id } = await payload<{ id: string }>(await api.post(`/api/scenes/${scene.id}/exports`, { data: { kind, options: { takeId: a.id, ...(kind === 'stage' ? { mvrHierarchy: 'flat' } : kind === 'engine' ? { target: 'godot4' } : {}) } } }), 202);
    await expect.poll(async () => (await payload<{ status: string }>(await api.get(`/api/exports/${id}`))).status, onceASecond).toBe('succeeded');
    const readiness = await payload<{ source: { take: unknown; revision: number } }>(await api.get(`/api/exports/${id}/readiness`));
    expect(readiness.source).toMatchObject({ take: { id: a.id, name: 'A' }, revision: a.sceneRevision });
    const bytes = await (await api.get(`/api/exports/${id}/archive`)).body(), files = unzipSync(bytes);
    expect(files[file]?.byteLength, file).toBeGreaterThan(0);
    expect(JSON.parse(strFromU8(files['experience/plan.json'])).routes[0].stopIds, kind).toEqual(experienceOf(original)!.routes[0].stopIds);
    expect(JSON.parse(strFromU8(files['package-info.json'])).source.snapshotSha256, kind).toBe(snapshotDigest(original));
    await testInfo.attach(`${kind}-A.zip`, { body: bytes, contentType: 'application/zip' });
  }
  expect(packages.map(({ kind, cue, emitter }) => ({ kind, cue, emitter }))).toEqual(Object.keys(primary).map(kind => ({ kind, cue: true, emitter: true })));

  const disclosing = (pattern: RegExp) => packages.filter(row => row.assumptions.some(text => pattern.test(text))).map(row => row.kind);
  expect({ cues: disclosing(/\bcues?\b/i), sound: disclosing(/\b(sounds?|audio|emitters?)\b/i) }).toEqual({ cues: Object.keys(primary), sound: Object.keys(primary) });

  expect(hash(JSON.stringify((await payload<Take>(await api.get(`/api/takes/${a.id}`))).snapshot))).toBe(aDigest);
  await testInfo.attach('full-second-revision-local', { contentType: 'application/json', body: JSON.stringify({
    scope: 'local', a: { revision: a.sceneRevision, digest: snapshotDigest(original), ...at(original), emitter: from }, b: { revision: b.sceneRevision, digest: snapshotDigest(revised), ...at(revised), emitter: to, stopIds: revisedStops }, packages,
  }, null, 2) });
});
