// #140 Power/AV schedule from the saved #133 preset and the #135 evidence model.
// Synthetic fixture only: no real site, device or receiver evidence.
import { beforeEach, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import golden from '../../tests/fixtures/experience/power-av-schedule.csv?raw';
import '../../shared/lens/experience/registration';
import type { Scene } from '../../shared/scene';
import { analyzeExperience } from '../../shared/lens/experience/analysis';
import { experienceOp, savedExperienceSchema } from '../../shared/lens/experience/saved';
import { POWER_AV_HEADER, powerAvScheduleCsv, type AvSetup } from '../../shared/lens/experience/power-av';
import { powerAvObjectInputs, powerAvPlan, powerAvScene, powerAvSetup } from '../../tests/fixtures/experience/power-av';
import { savedPreset } from '../../tests/fixtures/experience/saved-preset';
import { parseCsv } from '../services/export/csv';
import { contributor } from '../services/export/registry';
import { loadExtras, planPackage } from '../services/export/manifest';
import { createScene, edit, getScene } from './scene-fixtures';
import { avOf, avOp, bindAvObject, emptyAv } from '../../shared/lens/experience/av-scene';
import { writeScene } from '../services/scene';
import { registerUser, resetDatabase, type TestUser } from './helpers';

const SOURCE = { revision: 12, take: { number: 4, name: 'AV pass' } };
const PATH = 'experience/power-av-schedule.csv';
const table = (text: string) => {
  const [header, ...rows] = parseCsv(text);
  expect(header).toEqual(POWER_AV_HEADER);
  for (const r of rows) expect(r).toHaveLength(POWER_AV_HEADER.length);
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])) as Record<string, string>);
};
const byDevice = (text: string) => new Map(table(text).map((r) => [r['Device ID'], r]));
const withObject = (s: Scene, objectId: string, change: (o: Scene['objects'][number]) => void) => {
  const next = structuredClone(s);
  change(next.objects.find((o) => o.id === objectId)!);
  return next;
};

it('matches the exact mixed-evidence fixture, deterministically', () => {
  const out = powerAvScheduleCsv(powerAvScene(), SOURCE, powerAvSetup());
  expect(out).toBe(golden);
  const shuffled = structuredClone(powerAvScene());
  shuffled.objects.reverse();
  expect(powerAvScheduleCsv(shuffled, SOURCE, powerAvSetup())).toBe(out);
});

it('asks which setup applies when two saved setups name the same projector', () => {
  const first = powerAvSetup(), second = powerAvSetup();
  second.input.lensThrowRatio = { state: 'measured', value: { min: .8, max: 1 }, source: 'manufacturer', reference: 'Synthetic alternative' };
  const row = byDevice(powerAvScheduleCsv(powerAvScene(), SOURCE, [first, second])).get('eq-projector')!;
  expect(row).toMatchObject({
    'Throw/range min (m)': '', 'Throw/range max (m)': '', 'Throw/range evidence': 'missing', 'Within throw range': '',
  });
  expect(row['Unresolved questions']).toContain('Choose which saved AV set-up applies to Main projector');
});

it('writes one row per relevant saved device with explicit units and evidence', () => {
  const rows = table(golden);
  // The unlit wall graphic has no power and no AV role; every other device has one row, in saved order.
  expect(rows.map((r) => r['Device ID'])).toEqual(['eq-projector', 'eq-led', 'eq-speaker', 'eq-server', 'eq-lit-sign', 'eq-preview']);
  for (const h of POWER_AV_HEADER.filter((h) => /\(m\)|\(W\)/.test(h))) expect(h).toMatch(/\((m|W)\)$/);
  const at = byDevice(golden);
  expect(at.get('eq-projector')).toMatchObject({ 'Throw/range': 'Throw distance', 'Throw/range min (m)': '3.84', 'Throw/range max (m)': '4.8', 'Throw/range evidence': 'measured', 'Within throw range': 'yes (assumed)', 'Power evidence': 'assumed', 'Power basis': 'manufacturer rating' });
  expect(at.get('eq-led')).toMatchObject({ 'Throw/range evidence': 'missing', 'Power evidence': 'assumed', 'Power basis': 'owner estimate' });
  expect(at.get('eq-speaker')).toMatchObject({ 'Rated power (W)': '', 'Power evidence': 'missing', 'Throw/range': 'Coverage range', 'Throw/range evidence': 'missing' });
  expect(at.get('eq-server')).toMatchObject({ 'Throw/range evidence': 'not applicable', 'Unresolved questions': '' });
  expect(at.get('eq-lit-sign')!['Device']).toBe("'=Lit sign");
  expect(at.get('eq-preview')!['Location basis']).toMatch(/^generated geometry/);
  // Scene geometry and nameplate ratings are never measured; every gap carries an actionable question.
  for (const r of rows) {
    expect(r['Location evidence']).toBe('assumed');
    expect(r['Power evidence']).not.toBe('measured');
    if (r['Power evidence'] === 'missing' || r['Throw/range evidence'] === 'missing') expect(r['Unresolved questions']).not.toBe('');
  }
  expect(at.get('eq-speaker')!['Unresolved questions']).toContain('Rated power (W) for Speaker left is unknown');
});

it('never shows stale, generated or unbound geometry as measured', () => {
  const scene = powerAvScene();
  // Screen resized after the width was measured.
  const resized = byDevice(powerAvScheduleCsv(withObject(scene, 'projection-screen', (o) => { o.size.width = 3; }), SOURCE, powerAvSetup())).get('eq-projector')!;
  expect(resized['Throw/range evidence']).toBe('assumed');
  expect(resized['Unresolved questions']).toContain('moved or changed since it was measured');
  // Screen is visual-only generated geometry.
  const generated = byDevice(powerAvScheduleCsv(withObject(scene, 'projection-screen', (o) => { o.provenance = 'visual only'; }), SOURCE, powerAvSetup())).get('eq-projector')!;
  expect(generated['Throw/range evidence']).toBe('assumed');
  expect(generated['Throw/range basis']).toContain('Screen width: assumed (generated)');
  expect(generated['Unresolved questions']).toContain('generated geometry');
  // The bound lens no longer exists in the scene: its throw evidence is dropped, not carried.
  const gone: AvSetup = { ...powerAvSetup(), lensObjectId: 'deleted-projector' };
  const unbound = byDevice(powerAvScheduleCsv(scene, SOURCE, gone)).get('eq-projector')!;
  expect(unbound['Throw/range evidence']).toBe('missing');
  // A moved lens only weakens what depends on its position.
  const moved = byDevice(powerAvScheduleCsv(withObject(scene, 'projector-main', (o) => { o.position.z = 1; }), SOURCE, powerAvSetup())).get('eq-projector')!;
  expect(moved['Throw/range evidence']).toBe('measured');
  expect(moved['Unresolved questions']).toContain('lensPosition: projector-main moved');
  // Without a saved AV set-up (main today) nothing in the file is measured.
  expect(powerAvScheduleCsv(scene, SOURCE)).not.toMatch(/"measured"/);
});

it('rejects evidence the #135 schema forbids', () => {
  const setup = powerAvSetup();
  setup.input.lensThrowRatio = { state: 'measured', value: { min: 1.2, max: 1.5 }, source: 'generated', reference: 'Generated' };
  expect(() => powerAvScheduleCsv(powerAvScene(), SOURCE, setup)).toThrow('A generated value cannot be labelled measured');
  const reversed = powerAvSetup();
  reversed.input.lensThrowRatio = { state: 'assumed', value: { min: 2, max: 1 }, source: 'manufacturer', reference: 'Datasheet' };
  expect(() => powerAvScheduleCsv(powerAvScene(), SOURCE, reversed)).toThrow('Throw-ratio range is reversed');
});

let user: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser('power-av@example.invalid'); });

it('ships in every package kind from the saved preset; without a saved AV set-up throw/range is missing', async () => {
  const scene = await createScene(user, { bounds: { width: 20, depth: 12, height: 8 } });
  expect((await edit(user, scene.id, powerAvObjectInputs().map((object) => ({ type: 'add', object })))).status).toBe(200);
  expect((await edit(user, scene.id, [experienceOp(powerAvPlan(scene))])).status).toBe(200);
  const saved = await getScene(user, scene.id);
  for (const kind of ['previs', 'stage', 'engine', 'bim'] as const) {
    const ctx = { env, userId: user.id, sceneId: saved.id, scene: saved };
    const pkg = planPackage(saved, kind, await loadExtras(ctx, kind));
    const file = pkg.files.find((f) => f.path === PATH)!;
    expect(file.writer).toBe('experience-power-av');
    expect(file.fidelity).toBe('exact');
    expect(pkg.targets.find((t) => t.id === `${kind}-experience-av`)).toMatchObject({ status: 'Built in' });
    const out = await contributor(file.writer)!.write(file.path, saved, undefined, ctx) as string;
    expect(out).toBe(powerAvScheduleCsv(saved, { revision: saved.revision, take: null }));
    const rows = byDevice(out);
    expect(rows.get('eq-projector')!['Throw/range evidence']).toBe('missing');
    expect(rows.get('eq-projector')!['Unresolved questions']).toContain('Bind Main projector as the lens of a saved AV set-up');
  }
});

it('keeps legacy packages unchanged: no preset, no file; an equipment-free preset, a header-only schedule', async () => {
  const scene = await createScene(user, { bounds: { width: 20, depth: 12, height: 8 } });
  const bare = await getScene(user, scene.id);
  const ctx = { env, userId: user.id, sceneId: bare.id, scene: bare };
  const pkg = planPackage(bare, 'stage', await loadExtras(ctx, 'stage'));
  expect(pkg.files.some((f) => f.path.startsWith('experience/'))).toBe(false);
  expect(pkg.targets.some((t) => t.id === 'stage-experience-av')).toBe(false);
  // A preset saved before this change (no equipment) still exports and parses.
  expect((await edit(user, scene.id, [experienceOp(savedPreset(scene))])).status).toBe(200);
  const older = await getScene(user, scene.id);
  const text = powerAvScheduleCsv(older, { revision: older.revision, take: null });
  expect(table(text)).toEqual([]);
});

// ---- Saved AV set-up (#135 / #224) through the package writer ----
async function savedScene() {
  const scene = await createScene(user, { bounds: { width: 20, depth: 12, height: 8 } });
  const viewer = { ...powerAvObjectInputs()[0], id: 'viewer-eye', name: 'Design viewer', position: { x: -6, y: 1.2, z: 1 }, size: { width: 0.2, height: 0.2, depth: 0.2 } };
  expect((await edit(user, scene.id, [...powerAvObjectInputs(), viewer].map((object) => ({ type: 'add', object })))).status).toBe(200);
  expect((await edit(user, scene.id, [experienceOp(powerAvPlan(scene))])).status).toBe(200);
  return getScene(user, scene.id);
}
/** Bind roles, then mark every bound geometric input measured by a synthetic survey. */
function measuredSetup(scene: Scene, bindings: Partial<Record<'screen' | 'lens' | 'viewer', string>>) {
  let setup = emptyAv();
  for (const [role, id] of Object.entries(bindings) as ['screen' | 'lens' | 'viewer', string][]) setup = bindAvObject(setup, scene, role, id);
  for (const key of ['screenWidthM', 'screenHeightM', 'screenPlacement', 'lensPosition', 'viewerEye'] as const) {
    const v = setup.input[key];
    if (v.state !== 'missing') Reflect.set(setup.input, key, { ...v, state: 'measured', source: 'survey', reference: 'Synthetic survey, not a real venue' });
  }
  if (bindings.lens) setup.input.lensThrowRatio = { state: 'measured', value: { min: 1.2, max: 1.5 }, source: 'survey', reference: 'Synthetic lens label read' };
  return setup;
}
async function packageRows(scene: Scene) {
  const ctx = { env, userId: user.id, sceneId: scene.id, scene };
  const file = planPackage(scene, 'stage', await loadExtras(ctx, 'stage')).files.find((f) => f.path === PATH)!;
  const out = await contributor(file.writer)!.write(file.path, scene, undefined, ctx) as string;
  return { out, rows: byDevice(out) };
}

it('uses the saved AV set-up: a bound projector reads measured throw with units and source revision', async () => {
  let scene = await savedScene();
  expect((await edit(user, scene.id, [avOp(measuredSetup(scene, { screen: 'projection-screen', lens: 'projector-main' }))])).status).toBe(200);
  scene = await getScene(user, scene.id);
  const { rows } = await packageRows(scene);
  const p = rows.get('eq-projector')!;
  expect(p).toMatchObject({ 'Throw/range': 'Throw distance', 'Throw/range min (m)': '3.84', 'Throw/range max (m)': '4.8', 'Throw/range evidence': 'measured', 'Within throw range': 'yes (measured)', 'Source': `live scene, revision ${scene.revision}` });
  expect(p['Throw/range basis']).toBe('Screen width: measured (survey); Lens throw ratio: measured (survey)');
  expect(p['Unresolved questions']).toBe('');
  // Location and power are never promoted by AV evidence.
  expect(p['Location evidence']).toBe('assumed');
  expect(p['Power evidence']).toBe('assumed');
  // The LED wall is not in this set-up.
  expect(rows.get('eq-led')!['Throw/range evidence']).toBe('missing');
});

it('uses the saved AV set-up: a bound LED screen reads measured viewer distance', async () => {
  let scene = await savedScene();
  expect((await edit(user, scene.id, [avOp(measuredSetup(scene, { screen: 'led-wall', viewer: 'viewer-eye' }))])).status).toBe(200);
  scene = await getScene(user, scene.id);
  const led = (await packageRows(scene)).rows.get('eq-led')!;
  const d = Math.hypot(-6 - -6, 1.2 - 1.5, 1 - -3.9);
  expect(led['Throw/range']).toBe('Viewer to screen centre');
  expect(Number(led['Throw/range min (m)'])).toBeCloseTo(d, 6);
  expect(led['Throw/range max (m)']).toBe(led['Throw/range min (m)']);
  expect(led['Throw/range evidence']).toBe('measured');
  // The projector has no lens binding here.
  expect((await packageRows(scene)).rows.get('eq-projector')!['Throw/range evidence']).toBe('missing');
});

it('negative controls: stale, unbound and generated geometry never read measured', async () => {
  let scene = await savedScene();
  const setup = measuredSetup(scene, { screen: 'projection-screen', lens: 'projector-main' });
  expect((await edit(user, scene.id, [avOp(setup)])).status).toBe(200);

  // Stale: the screen is resized after its width was measured.
  expect((await edit(user, scene.id, [{ type: 'resize', id: 'projection-screen', size: { width: 3, height: 1.8, depth: 0.05 } }])).status).toBe(200);
  scene = await getScene(user, scene.id);
  const stale = (await packageRows(scene)).rows.get('eq-projector')!;
  expect(stale['Throw/range evidence']).toBe('assumed');
  expect(stale['Throw/range min (m)']).toBe('3.6');
  expect(stale['Throw/range basis']).toContain('Screen width: assumed (drawing)');
  expect(stale['Unresolved questions']).toContain('Screen width (m) changed in the scene since it was measured; re-measure on site');

  // Unbound: the lens binding is cleared; its throw-ratio evidence goes with it.
  expect((await edit(user, scene.id, [avOp(bindAvObject(avOf(scene)!, scene, 'lens', null))])).status).toBe(200);
  scene = await getScene(user, scene.id);
  const unbound = (await packageRows(scene)).rows.get('eq-projector')!;
  expect(unbound['Throw/range evidence']).toBe('missing');
  expect(unbound['Unresolved questions']).toContain('Bind Main projector as the lens of a saved AV set-up');

  // Generated: the screen becomes a generated mesh after a measured binding.
  expect((await edit(user, scene.id, [avOp(measuredSetup(scene, { screen: 'projection-screen', lens: 'projector-main' }))])).status).toBe(200);
  const meshKey = `users/${user.id}/models/screen.glb`;
  await env.BUCKET.put(meshKey, new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]));
  scene = await getScene(user, scene.id);
  expect((await writeScene(env, user.id, scene.id, { baseRevision: scene.revision, ops: [{ type: 'set asset', id: 'projection-screen', asset: meshKey }] }, 'test', 'generated asset')).status).toBe(200);
  scene = await getScene(user, scene.id);
  const generated = (await packageRows(scene)).rows.get('eq-projector')!;
  expect(generated['Throw/range evidence']).toBe('assumed');
  expect(generated['Throw/range basis']).toContain('Screen width: assumed (generated)');
  expect(generated['Unresolved questions']).toContain('Screen width (m) comes from generated geometry; measure the real device on site');

  // None of the three negative controls reads measured.
  for (const row of [stale, unbound, generated]) expect(row['Throw/range evidence']).not.toBe('measured');
});

it('lists a power point entered with an existing kind, but its supply capacity has no column (#47 b)', () => {
  // #47 asks for "power points" in this schedule; the saved schema has no power-point kind.
  // The closest supported entry is an `installation` row on a drawn floor box, capacity in notes.
  const scene = structuredClone(powerAvScene());
  scene.objects.push({ ...scene.objects.find((o) => o.id === 'media-server')!, id: 'floor-box-1', name: 'Floor box FB-1', position: { x: 2, y: 0, z: 1 }, size: { width: 0.3, height: 0.1, depth: 0.3 } });
  const plan = powerAvPlan(scene);
  plan.equipment.push({ id: 'eq-power-fb1', objectId: 'floor-box-1', zoneId: 'zone-entry', kind: 'installation', ratedWatts: null, powerSource: 'unknown', notes: 'Power point: 16 A single-phase supply (synthetic)' });
  scene.settings['lens-experience'] = savedExperienceSchema.parse(plan);
  const row = byDevice(powerAvScheduleCsv(scene, SOURCE, powerAvSetup())).get('eq-power-fb1')!;
  // Location, zone and grid set-out come through like any device.
  expect(row).toMatchObject({ Device: 'Floor box FB-1', Kind: 'installation', 'Zone ID': 'zone-entry', 'X (m)': '2', 'Z (m)': '1', 'Location evidence': 'assumed', 'Throw/range evidence': 'not applicable', Notes: 'Power point: 16 A single-phase supply (synthetic)' });
  // But "Rated power (W)" is a load: the supply has no capacity column, and the row asks for a draw rating it does not have.
  expect(row['Rated power (W)']).toBe('');
  expect(row['Power evidence']).toBe('missing');
  expect(row['Unresolved questions']).toBe('Rated power (W) for Floor box FB-1 is unknown: supply the manufacturer rating or an owner estimate');
  // Nothing in the schedule distinguishes the supply from a device that draws power.
  expect(POWER_AV_HEADER.some((h) => /supply|capacity|circuit|outlet|power point/i.test(h))).toBe(false);
  // Putting the 16 A x 230 V capacity in "Rated power (W)" instead would be counted as load.
  const before = analyzeExperience(plan, scene).indicativePower.knownRatedWatts;
  plan.equipment.at(-1)!.ratedWatts = 3680;
  plan.equipment.at(-1)!.powerSource = 'owner-estimate';
  expect(analyzeExperience(plan, scene).indicativePower.knownRatedWatts).toBe(before + 3680);
});
