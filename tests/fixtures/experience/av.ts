import type { Scene, SceneObject } from '../../../shared/scene';
import { newExperience, EXPERIENCE_KEY } from '../../../shared/lens/experience/saved';
import { bindAvObject, emptyAv, type SavedAv } from '../../../shared/lens/experience/av-scene';
export function avObjects(): SceneObject[] {
  return [
    { id: 'screen', name: 'Fixture screen', position: { x: 0, y: 2, z: 0 }, size: { width: 4, depth: .1, height: 2.25 } },
    { id: 'lens', name: 'Fixture lens', position: { x: 0, y: 2, z: 7 }, size: { width: .2, depth: .2, height: .2 } },
    { id: 'viewer', name: 'Fixture viewer', position: { x: 0, y: 1.2, z: 6 }, size: { width: .2, depth: .2, height: .2 } },
    { id: 'unknown-lens', name: 'Lens without optical data', position: { x: -3, y: 2, z: 7 }, size: { width: .2, depth: .2, height: .2 } },
  ].map(o => ({ ...o, parentId: null, group: 'props', role: '', kind: 'volume', params: {}, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, provenance: 'exact' }));
}
export function avScene(): Scene {
  const scene: Scene = { id: 'av-scene', projectId: 'av-project', title: 'Synthetic AV hand fixture', discipline: 'stage', bounds: { width: 20, depth: 20, height: 8 }, revision: 1, settings: {}, objects: avObjects() };
  scene.settings[EXPERIENCE_KEY] = newExperience(scene, 'experiential'); return scene;
}
export function avSetup(scene: Scene, measured = true): SavedAv {
  let setup = emptyAv();
  for (const role of ['screen', 'lens', 'viewer'] as const) setup = bindAvObject(setup, scene, role, role);
  if (measured) for (const key of ['screenWidthM', 'screenHeightM', 'screenPlacement', 'lensPosition', 'viewerEye'] as const) {
    const value = setup.input[key];
    if (value.state !== 'missing') Reflect.set(setup.input, key, { ...value, state: 'measured', source: 'survey', reference: 'Authored numeric oracle; synthetic survey label, not a real venue' });
  }
  setup.input.lensThrowRatio = { state: 'measured', value: { min: 1.5, max: 2 }, source: 'manufacturer', reference: 'Authored ratio fixture, not an equipment recommendation' };
  setup.input.ceilingHeightM = { state: 'assumed', value: 3.2, source: 'estimate', reference: 'Unverified ceiling height' };
  return setup;
}
