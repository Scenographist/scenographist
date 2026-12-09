// #140 Power/AV schedule from the saved #133 preset and the #135 evidence model.
// Synthetic fixture only: no real site, device or receiver evidence.
import { beforeEach, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import golden from '../../tests/fixtures/experience/power-av-schedule.csv?raw';
import '../../shared/lens/experience/registration';
import type { Scene } from '../../shared/scene';
import { experienceOp } from '../../shared/lens/experience/saved';
import { POWER_AV_HEADER, powerAvScheduleCsv, type AvSetup } from '../../shared/lens/experience/power-av';
import { powerAvObjectInputs, powerAvPlan, powerAvScene, powerAvSetup } from '../../tests/fixtures/experience/power-av';
import { savedPreset } from '../../tests/fixtures/experience/saved-preset';
import { parseCsv } from '../services/export/csv';
import { contributor } from '../services/export/registry';
import { loadExtras, planPackage } from '../services/export/manifest';
import { createScene, edit, getScene } from './scene-fixtures';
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

it('ships in every package kind from the saved preset, with throw/range missing until #201', async () => {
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
