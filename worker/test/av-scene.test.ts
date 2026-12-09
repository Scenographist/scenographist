import { expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { applyOps, sceneSchema } from '../../shared/scene';
import { avEvidenceHandoff, avOf, avOp, bindAvObject, emptyAv, resolveAvInput, savedAvSchema } from '../../shared/lens/experience/av-scene';
import { avScene, avSetup } from '../../tests/fixtures/experience/av';
import { createScene, edit, getScene } from './scene-fixtures';
import { json, registerUser, requestAs, resetDatabase } from './helpers';
import type { Take } from '../../shared/takes';
import { experienceOp } from '../../shared/lens/experience/saved';
import { savedPreset } from '../../tests/fixtures/experience/saved-preset';
const byId = (report: NonNullable<ReturnType<typeof avEvidenceHandoff>>) => Object.fromEntries(report.results.map(r => [r.id, r]));

it('matches independent hand equations and carries values, canonical units, references and missing questions', () => {
  const scene = avScene(), setup = avSetup(scene), report = avEvidenceHandoff(scene, setup)!;
  expect(report.source).toBe('preview');
  expect(avEvidenceHandoff(applyOps(scene, [avOp(setup)]))!.source).toBe('saved');
  const r = byId(report);
  expect(r.throwDistanceMinM.value).toBeCloseTo(4 * 1.5, 9);
  expect(r.throwDistanceMaxM.value).toBeCloseTo(4 * 2, 9);
  expect(r.viewerDistanceM.value).toBeCloseTo(Math.sqrt(36 + .64), 9);
  expect(r.viewerHorizontalSpanDeg.value).toBeCloseTo(2 * Math.atan(2 / 6) * 180 / Math.PI, 9);
  expect(r.viewerVerticalSpanDeg.value).toBeCloseTo((Math.atan(1.925 / 6) + Math.atan(.325 / 6)) * 180 / Math.PI, 9);
  expect(r.screenTopCeilingClearanceM).toMatchObject({ value: expect.closeTo(.075, 9), evidence: 'assumed' });
  expect(report.inputs.find(i => i.id === 'screenWidthM')).toMatchObject({ value: 4, state: 'measured', source: 'survey', reference: expect.any(String), unit: 'm' });
  expect(report.units).toEqual({ length: 'm', angle: 'degrees' });
  setup.input.lensThrowRatio = { state: 'missing' };
  const missing = avEvidenceHandoff(scene, setup)!;
  expect(byId(missing).throwDistanceMinM).toMatchObject({ value: null, evidence: 'blocked', missing: ['lensThrowRatio'] });
  expect(missing.unresolved).toContainEqual(expect.objectContaining({ input: 'lensThrowRatio', question: 'Lens throw ratio (ratio) is missing' }));
});
it('downgrades changed geometry and generated ancestry instead of trusting stale measured values', () => {
  const scene = avScene(), setup = avSetup(scene);
  scene.objects[0].size.width = 5;
  expect(resolveAvInput(setup, scene).screenWidthM).toMatchObject({ value: 5, state: 'assumed', source: 'drawing' });
  expect(byId(avEvidenceHandoff(scene, setup)!).throwDistanceMinM.evidence).toBe('assumed');
  scene.objects[0].size.width = 4;
  scene.objects[0].provenance = 'visual only';
  const before = JSON.stringify(scene.objects);
  const report = avEvidenceHandoff(scene, setup)!;
  expect(report.inputs.find(i => i.id === 'screenWidthM')).toMatchObject({ state: 'assumed', source: 'generated' });
  expect(byId(report).throwDistanceMinM.evidence).toBe('assumed');
  expect(JSON.stringify(scene.objects)).toBe(before);
  const parent = { ...structuredClone(scene.objects[0]), id: 'generated-parent' };
  scene.objects.push(parent); scene.objects[0].provenance = 'exact'; scene.objects[0].parentId = parent.id;
  expect(resolveAvInput(setup, scene).screenPlacement).toMatchObject({ state: 'assumed', source: 'generated' });
});
it('reports deleted sources and stale zone/route IDs as missing without fabricating a position', () => {
  const scene = avScene(), setup = avSetup(scene);
  setup.zoneId = 'deleted-zone'; setup.routeId = 'deleted-route'; scene.objects = scene.objects.filter(o => o.id !== 'viewer');
  const report = avEvidenceHandoff(scene, setup)!;
  expect(byId(report).viewerDistanceM).toMatchObject({ value: null, evidence: 'blocked', missing: ['viewerEye'] });
  expect(report.unresolved.map(q => q.input)).toEqual(expect.arrayContaining(['viewerEye', 'zoneId', 'routeId']));
  expect(() => bindAvObject(setup, scene, 'viewer', 'foreign')).toThrow('no longer exists');
});
it('does not reuse a different or deleted lens optical ratio', () => {
  const scene = avScene(), setup = avSetup(scene);
  const changed = bindAvObject(setup, scene, 'lens', 'unknown-lens');
  expect(byId(avEvidenceHandoff(scene, changed)!).throwDistanceMinM).toMatchObject({ value: null, evidence: 'blocked', missing: ['lensThrowRatio'] });
  scene.objects = scene.objects.filter(o => o.id !== 'lens');
  expect(byId(avEvidenceHandoff(scene, setup)!).throwDistanceMaxM).toMatchObject({ value: null, evidence: 'blocked', missing: ['lensThrowRatio'] });
});
it('leaves absent setup and existing scene JSON unchanged, and validates all saved inputs', () => {
  const scene = avScene(), before = JSON.stringify(scene);
  expect(avOf(scene)).toBeNull(); expect(avEvidenceHandoff(scene)).toBeNull(); expect(JSON.stringify(scene)).toBe(before);
  expect(sceneSchema.parse(scene)).toEqual(scene);
  for (const value of [NaN, Infinity, -1, 0]) {
    const setup = avSetup(scene); setup.input.ceilingHeightM = { state: 'assumed', source: 'estimate', reference: 'bad', value };
    expect(savedAvSchema.safeParse(setup).success).toBe(false);
  }
  expect(bindAvObject(avSetup(scene), scene, 'lens', null).input.lensPosition).toEqual({ state: 'missing' });
  expect(emptyAv().input.lensThrowRatio).toEqual({ state: 'missing' });
});
it('persists via real scene ops/reload, restores take evidence, refuses stale and cross-owner writes', async () => {
  await resetDatabase(); const owner = await registerUser('av-owner@example.invalid');
  let scene = await createScene(owner, { bounds: { width: 20, depth: 20, height: 8 } });
  const source = avScene();
  const added = await edit(owner, scene.id, [...source.objects.map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(savedPreset(scene))]);
  expect(added.status).toBe(200); scene = await added.json();
  const setup = avSetup(scene);
  setup.zoneId = 'zone-entry'; setup.routeId = 'route-journey';
  expect((await edit(owner, scene.id, [avOp(setup)])).status).toBe(200);
  scene = await getScene(owner, scene.id); expect(avOf(scene)).toEqual(setup);
  const take = await (await requestAs(owner, `/api/scenes/${scene.id}/takes`, json('POST', { name: 'AV evidence' }))).json() as Take;
  const changed = structuredClone(setup); changed.input.lensThrowRatio = { state: 'missing' };
  for (const value of [changed, setup, changed]) {
    expect((await edit(owner, scene.id, [avOp(value)])).status).toBe(200);
    expect(avOf(await getScene(owner, scene.id))).toEqual(value);
  }
  expect((await requestAs(owner, `/api/takes/${take.id}/restore`, json('POST', {}))).status).toBe(200);
  expect(avOf(await getScene(owner, scene.id))).toEqual(setup);
  expect((await requestAs(owner, `/api/scenes/${scene.id}/ops`, json('POST', { baseRevision: scene.revision, ops: [avOp(null)] }))).status).toBe(409);
  const other = await registerUser('av-other@example.invalid');
  expect((await requestAs(other, `/api/scenes/${scene.id}/ops`, json('POST', { baseRevision: 0, ops: [avOp(setup)] }))).status).toBe(404);
  expect(avOf(applyOps(source, [avOp(setup)]))).toEqual(setup);
});
it('keeps actual Worker-derived generated provenance visual-only after AV setup and reload', async () => {
  await resetDatabase(); const owner = await registerUser('av-generated@example.invalid');
  const scene = await createScene(owner, { bounds: { width: 20, depth: 20, height: 8 } });
  const source = avScene(), key = `users/${owner.id}/models/synthetic-generated.glb`;
  // Recorded completed job metadata only; no provider invocation or claim of a real model output.
  await env.DB.prepare("INSERT INTO generation_jobs(id,user_id,mode,status,prompt,r2_key,created_at,updated_at) VALUES('av-recorded-job',?,'3D','succeeded','synthetic provenance fixture',?,datetime('now'),datetime('now'))").bind(owner.id, key).run();
  source.objects[0].asset = key;
  expect((await edit(owner, scene.id, source.objects.map(({ provenance, ...object }) => ({ type: 'add', object })))).status).toBe(200);
  const generated = await getScene(owner, scene.id), before = structuredClone(generated.objects);
  expect(generated.objects[0].provenance).toBe('visual only');
  const setup = avSetup(generated); // Even an explicit survey label cannot upgrade this source.
  expect((await edit(owner, scene.id, [avOp(setup)])).status).toBe(200);
  const saved = await getScene(owner, scene.id);
  expect(saved.objects).toEqual(before);
  expect(avEvidenceHandoff(saved)!.inputs.find(i => i.id === 'screenWidthM')).toMatchObject({ state: 'assumed', source: 'generated' });
});
it('does not carry measured or optical evidence to a different object rebound by a raw settings write', async () => {
  await resetDatabase(); const owner = await registerUser('av-rebind@example.invalid');
  let scene = await createScene(owner, { bounds: { width: 20, depth: 20, height: 8 } });
  const source = avScene();
  source.objects.push({ ...structuredClone(source.objects[0]), id: 'twin-screen', name: 'Same-size second screen', position: { x: 6, y: 2, z: 0 } });
  expect((await edit(owner, scene.id, source.objects.map(({ provenance, ...object }) => ({ type: 'add', object })))).status).toBe(200);
  scene = await getScene(owner, scene.id);
  const setup = avSetup(scene);
  expect(setup.evidenceObjectIds).toEqual({ screen: 'screen', lens: 'lens', viewer: 'viewer' });
  // An API or MCP writer swaps bindings without bindAvObject and keeps every claim.
  const raw = { ...structuredClone(setup), lensObjectId: 'unknown-lens', screenObjectId: 'twin-screen' };
  expect((await edit(owner, scene.id, [avOp(raw)])).status).toBe(200);
  scene = await getScene(owner, scene.id);
  expect(avOf(scene)).toEqual(raw); // Stored as written; the resolver decides what it is worth.
  const report = avEvidenceHandoff(scene)!, input = resolveAvInput(avOf(scene)!, scene);
  expect(input.lensThrowRatio).toEqual({ state: 'missing' });
  expect(byId(report).throwDistanceMinM).toMatchObject({ value: null, evidence: 'blocked', missing: ['lensThrowRatio'] });
  // Same width, different device: the survey of 'screen' does not describe 'twin-screen'.
  expect(input.screenWidthM).toMatchObject({ value: 4, state: 'assumed', source: 'drawing', reference: expect.stringContaining('not the one measured') });
  expect(input.screenPlacement).toMatchObject({ state: 'assumed', source: 'drawing' });
  expect(input.viewerEye).toMatchObject({ state: 'measured' }); // The unchanged viewer binding keeps its claim.
  expect(report.inputs.filter(i => i.state === 'measured').map(i => i.id)).toEqual(['viewerEye']);
});
it('does not trust measured claims whose object record is absent, and leaves recorded ones unchanged', async () => {
  const scene = avScene(), setup = avSetup(scene);
  const { evidenceObjectIds, ...legacy } = structuredClone(setup);
  expect(evidenceObjectIds).toBeDefined();
  expect(savedAvSchema.parse(legacy)).toEqual(legacy); // Optional for existing writers.
  const input = resolveAvInput(legacy, scene);
  expect(input.lensThrowRatio).toEqual({ state: 'missing' });
  expect((['screenWidthM', 'screenHeightM', 'screenPlacement', 'lensPosition', 'viewerEye'] as const).map(k => input[k].state)).toEqual(Array(5).fill('assumed'));
  // Rebinding through the helper restores verification for that role only.
  const rebound = bindAvObject(legacy, scene, 'viewer', 'viewer');
  expect(rebound.evidenceObjectIds).toEqual({ screen: null, lens: null, viewer: 'viewer' });
  // A correctly recorded setup is unchanged by the resolver.
  expect(resolveAvInput(setup, scene)).toEqual(setup.input);
  for (const bad of [{ screen: 'screen' }, { screen: '', lens: null, viewer: null }, { screen: null, lens: null, viewer: null, extra: 'x' }])
    expect(savedAvSchema.safeParse({ ...setup, evidenceObjectIds: bad }).success).toBe(false);
});
