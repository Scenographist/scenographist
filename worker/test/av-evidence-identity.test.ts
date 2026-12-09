/**
 * #135: saved AV evidence follows the object it was recorded against, through
 * the real scene-ops route, D1 reload, inspector-style and direct writes,
 * undo/redo (re-writing the previous value, as the client does), object
 * removal/restore and frozen-take restore. Synthetic fixture only.
 */
import { expect, it } from 'vitest';
import { avEvidenceHandoff, avOf, avOp, bindAvObject, type SavedAv } from '../../shared/lens/experience/av-scene';
import { avScene, avSetup } from '../../tests/fixtures/experience/av';
import type { Scene, SceneObject } from '../../shared/scene';
import type { Take } from '../../shared/takes';
import { createScene, edit, getScene } from './scene-fixtures';
import { json, registerUser, requestAs, resetDatabase, type TestUser } from './helpers';

const geometric = ['screenWidthM', 'screenHeightM', 'screenPlacement', 'lensPosition', 'viewerEye'] as const;
/** Labels a reader sees, and whether the result could claim the lens fits. */
function verdict(scene: Scene) {
  const report = avEvidenceHandoff(scene)!;
  const result = (id: string) => report.results.find(r => r.id === id)!;
  const fit = result('lensWithinThrowRange');
  return {
    labels: Object.fromEntries(report.inputs.filter(i => i.id !== 'ceilingHeightM').map(i => [i.id, i.state])),
    throwMin: { value: result('throwDistanceMinM').value, evidence: result('throwDistanceMinM').evidence },
    fit: { value: fit.value, evidence: fit.evidence },
    claimsMeasuredFit: fit.value === true && fit.evidence === 'measured',
  };
}
const MEASURED = {
  labels: { screenWidthM: 'measured', screenHeightM: 'measured', screenPlacement: 'measured', lensThrowRatio: 'measured', lensPosition: 'measured', viewerEye: 'measured' },
  throwMin: { value: 6, evidence: 'measured' }, fit: { value: true, evidence: 'measured' }, claimsMeasuredFit: true,
};
const LENS_UNVERIFIED = {
  labels: { ...MEASURED.labels, lensThrowRatio: 'missing', lensPosition: 'assumed' },
  throwMin: { value: null, evidence: 'blocked' }, fit: { value: null, evidence: 'blocked' }, claimsMeasuredFit: false,
};

async function setUp(email: string) {
  await resetDatabase();
  const owner = await registerUser(email);
  const scene = await createScene(owner, { bounds: { width: 20, depth: 20, height: 8 } });
  const objects = avScene().objects;
  // A second projector at the very same position: geometry alone cannot tell them apart.
  objects.push({ ...structuredClone(objects[1]), id: 'twin-lens', name: 'Second projector, no optical data' });
  objects.push({ ...structuredClone(objects[0]), id: 'twin-screen', name: 'Same-size screen', position: { x: 6, y: 2, z: 0 } });
  // Remove the twin lens from the primary's place so the fixture stays overlap-free.
  objects.at(-2)!.position = { x: 3, y: 2, z: 7 };
  expect((await edit(owner, scene.id, objects.map(({ provenance, ...object }) => ({ type: 'add', object })))).status).toBe(200);
  return { owner, sceneId: scene.id, objects };
}
async function save(owner: TestUser, id: string, value: SavedAv | Record<string, unknown> | null) {
  expect((await edit(owner, id, [avOp(value as SavedAv | null)])).status).toBe(200);
  return getScene(owner, id); // Every verdict below is read back from D1.
}

it('keeps measured, assumed and missing labels and the fit claim honest across rebinding, undo/redo, removal, reload and take restore', async () => {
  const { owner, sceneId, objects } = await setUp('av-journey@example.invalid');
  let scene = await getScene(owner, sceneId);
  const measured = avSetup(scene);
  scene = await save(owner, sceneId, measured);
  expect(verdict(scene)).toEqual(MEASURED);
  const take = await (await requestAs(owner, `/api/scenes/${sceneId}/takes`, json('POST', { name: 'Surveyed AV' }))).json() as Take;

  // 1. Inspector rebind of the measured lens: the helper drops the ratio.
  const inspector = bindAvObject(avOf(scene)!, scene, 'lens', 'twin-lens');
  scene = await save(owner, sceneId, inspector);
  expect(verdict(scene)).toEqual({ ...LENS_UNVERIFIED, labels: { ...LENS_UNVERIFIED.labels } });
  // Undo (re-write the previous saved value) and redo.
  scene = await save(owner, sceneId, measured);
  expect(verdict(scene)).toEqual(MEASURED);
  scene = await save(owner, sceneId, inspector);
  expect(verdict(scene).claimsMeasuredFit).toBe(false);

  // 2. Direct scene op: same rebind, but every measured claim is kept in the payload.
  const direct = { ...structuredClone(measured), lensObjectId: 'twin-lens' };
  scene = await save(owner, sceneId, direct);
  expect(avOf(scene)).toEqual(direct); // Stored exactly as written.
  expect(verdict(scene)).toEqual(LENS_UNVERIFIED);
  scene = await save(owner, sceneId, measured); // undo
  expect(verdict(scene)).toEqual(MEASURED);
  scene = await save(owner, sceneId, direct); // redo
  expect(verdict(scene)).toEqual(LENS_UNVERIFIED);
  scene = await save(owner, sceneId, measured);

  // 3. Direct rebind of the screen to a same-size different screen.
  scene = await save(owner, sceneId, { ...structuredClone(measured), screenObjectId: 'twin-screen' });
  expect(verdict(scene).labels).toMatchObject({ screenWidthM: 'assumed', screenHeightM: 'assumed', screenPlacement: 'assumed', lensThrowRatio: 'measured' });
  expect(verdict(scene).throwMin).toEqual({ value: 6, evidence: 'assumed' });
  expect(verdict(scene).claimsMeasuredFit).toBe(false);
  scene = await save(owner, sceneId, measured);

  // 4. Remove the bound screen, then restore it (an undo re-adds the same object).
  const screen = objects.find(o => o.id === 'screen')!;
  expect((await edit(owner, sceneId, [{ type: 'remove', id: 'screen' }])).status).toBe(200);
  scene = await getScene(owner, sceneId);
  expect(verdict(scene).labels).toMatchObject({ screenWidthM: 'missing', screenHeightM: 'missing', screenPlacement: 'missing' });
  expect(verdict(scene)).toMatchObject({ throwMin: { value: null, evidence: 'blocked' }, claimsMeasuredFit: false });
  const { provenance, ...restored } = screen as SceneObject;
  expect((await edit(owner, sceneId, [{ type: 'add', object: restored }])).status).toBe(200);
  scene = await getScene(owner, sceneId);
  // The saved claim names this object and its geometry is unchanged.
  expect(verdict(scene)).toEqual(MEASURED);
  // Restored somewhere else: the survey no longer describes it.
  expect((await edit(owner, sceneId, [{ type: 'remove', id: 'screen' }, { type: 'add', object: { ...restored, position: { x: 0, y: 2, z: -1 } } }])).status).toBe(200);
  scene = await getScene(owner, sceneId);
  expect(verdict(scene).labels.screenPlacement).toBe('assumed');
  expect(verdict(scene).claimsMeasuredFit).toBe(false);

  // 5. Restore the frozen take: the surveyed state returns, identically.
  scene = await save(owner, sceneId, direct);
  expect((await requestAs(owner, `/api/takes/${take.id}/restore`, json('POST', {}))).status).toBe(200);
  scene = await getScene(owner, sceneId);
  expect(avOf(scene)).toEqual(measured);
  expect(verdict(scene)).toEqual(MEASURED);
});

it('does not infer a historical measurement from an earlier payload without an evidence-object record', async () => {
  const { owner, sceneId } = await setUp('av-legacy@example.invalid');
  let scene = await getScene(owner, sceneId);
  const { evidenceObjectIds, ...earlier } = avSetup(scene);
  scene = await save(owner, sceneId, earlier);
  expect(avOf(scene)).toEqual(earlier); // Still a valid saved payload; nothing is rewritten.
  const v = verdict(scene);
  expect(Object.values(v.labels).includes('measured')).toBe(false);
  expect(v.labels).toEqual({ screenWidthM: 'assumed', screenHeightM: 'assumed', screenPlacement: 'assumed', lensThrowRatio: 'missing', lensPosition: 'assumed', viewerEye: 'assumed' });
  expect(v).toMatchObject({ throwMin: { value: null, evidence: 'blocked' }, claimsMeasuredFit: false });
  const report = avEvidenceHandoff(scene)!;
  expect(report.unresolved.map(q => q.input)).toContain('lensThrowRatio');
  for (const id of geometric)
    expect(report.inputs.find(i => i.id === id)!.reference).toMatch(/^Bound object is not the one measured: /);
  // Re-binding through the inspector records the object again, but cannot
  // restore an optical ratio the payload never tied to a device.
  let rebound = earlier as SavedAv;
  for (const role of ['screen', 'lens', 'viewer'] as const) rebound = bindAvObject(rebound, scene, role, role);
  scene = await save(owner, sceneId, rebound);
  expect(verdict(scene).labels).toEqual({ screenWidthM: 'assumed', screenHeightM: 'assumed', screenPlacement: 'assumed', lensThrowRatio: 'missing', lensPosition: 'assumed', viewerEye: 'assumed' });
});
