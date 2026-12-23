/**
 * Synthetic Power/AV schedule fixture (#140). Authored values only: nothing here
 * was measured on a real site, device or receiver. "measured" states below are
 * synthetic inputs that exercise the evidence rules.
 */
import { sceneSchema, type Scene, type SceneObject, type SceneObjectInput } from '../../../shared/scene';
import type { AvInspectorInput } from '../../../shared/lens/experience/av-inspector';
import type { AvSetup } from '../../../shared/lens/experience/power-av';
import { primitiveDefaults, primitiveGroup } from '../../../shared/blockout-geometry';
import { savedPreset } from './saved-preset';

const box = (id: string, name: string, position: { x: number; y: number; z: number }, size: { width: number; height: number; depth: number }, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name, group: primitiveGroup('box'), role: '', kind: 'box', params: primitiveDefaults('box', size.width, size.depth).params,
  position, size, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  provenance: 'exact', ...extra,
});

export const POWER_AV_OBJECTS = [
  box('projection-screen', 'Projection screen', { x: 6, y: 2, z: -3.9 }, { width: 3.2, height: 1.8, depth: 0.05 }),
  box('projector-main', 'Main projector', { x: 6, y: 2, z: 0.5 }, { width: 0.5, height: 0.25, depth: 0.6 }),
  box('led-wall', 'LED wall', { x: -6, y: 1.5, z: -3.9 }, { width: 2, height: 1.5, depth: 0.1 }),
  box('speaker-left', 'Speaker left', { x: 4.5, y: 2.2, z: -3.5 }, { width: 0.3, height: 0.5, depth: 0.3 }),
  box('media-server', 'Media server', { x: 7.5, y: 0.5, z: 3.5 }, { width: 0.5, height: 0.9, depth: 0.6 }),
  box('lit-sign', '=Lit sign', { x: -4, y: 2.5, z: -3.95 }, { width: 1.5, height: 0.4, depth: 0.05 }),
  box('wall-graphic', 'Wall graphic', { x: -2.5, y: 1.2, z: -3.95 }, { width: 1, height: 1, depth: 0.02 }),
  box('preview-projector', 'Preview projector', { x: -6, y: 2.6, z: 0.5 }, { width: 0.4, height: 0.2, depth: 0.4 }, { provenance: 'visual only' }),
];

/** The same objects as a client would add them; the server assigns provenance. */
export const powerAvObjectInputs = (): SceneObjectInput[] => POWER_AV_OBJECTS.map(({ provenance: _provenance, ...o }) => o);

export function powerAvPlan(scene: Pick<Scene, 'bounds'>) {
  const plan = savedPreset(scene);
  plan.equipment = [
    { id: 'eq-projector', objectId: 'projector-main', zoneId: 'zone-immersive-exit', kind: 'projection', ratedWatts: 450, powerSource: 'manufacturer', notes: '' },
    { id: 'eq-led', objectId: 'led-wall', zoneId: 'zone-entry', kind: 'led-screen', ratedWatts: 1200, powerSource: 'owner-estimate', notes: 'Peak white' },
    { id: 'eq-speaker', objectId: 'speaker-left', zoneId: 'zone-immersive-exit', kind: 'audio', ratedWatts: null, powerSource: 'unknown', notes: '' },
    { id: 'eq-server', objectId: 'media-server', zoneId: null, kind: 'av', ratedWatts: 300, powerSource: 'manufacturer', notes: '' },
    { id: 'eq-lit-sign', objectId: 'lit-sign', zoneId: 'zone-entry', kind: 'graphics', ratedWatts: 60, powerSource: 'owner-estimate', notes: '' },
    { id: 'eq-wall-graphic', objectId: 'wall-graphic', zoneId: 'zone-entry', kind: 'graphics', ratedWatts: null, powerSource: 'unknown', notes: '' },
    { id: 'eq-preview', objectId: 'preview-projector', zoneId: 'zone-entry', kind: 'projection', ratedWatts: null, powerSource: 'unknown', notes: '' },
  ];
  return plan;
}

export function powerAvScene(revision = 12): Scene {
  const bounds = { width: 20, depth: 12, height: 8 };
  return sceneSchema.parse({
    id: 'scene-power-av', projectId: 'project-synthetic', title: 'Synthetic AV stand', discipline: 'stage', revision, bounds,
    settings: { 'lens-experience': powerAvPlan({ bounds }) }, objects: POWER_AV_OBJECTS,
  });
}

/** Mixed evidence: measured screen width, throw ratio and lens position; assumed rest; viewer eye missing. */
export function powerAvSetup(): AvSetup {
  const input: AvInspectorInput = {
    screenWidthM: { state: 'measured', value: 3.2, source: 'survey', reference: 'Synthetic survey sheet A, line 4' },
    screenHeightM: { state: 'assumed', value: 1.8, source: 'drawing', reference: 'Assigned scene object projection-screen' },
    screenPlacement: { state: 'assumed', value: { position: { x: 6, y: 2, z: -3.9 }, rotationDegrees: { x: 0, y: 0, z: 0 } }, source: 'drawing', reference: 'Assigned scene object projection-screen' },
    lensThrowRatio: { state: 'measured', value: { min: 1.2, max: 1.5 }, source: 'survey', reference: 'Synthetic lens label read on site' },
    lensPosition: { state: 'measured', value: { x: 6, y: 2, z: 0.5 }, source: 'survey', reference: 'Synthetic laser measure' },
    viewerEye: { state: 'missing' },
    ceilingHeightM: { state: 'assumed', value: 4.5, source: 'estimate', reference: 'Synthetic venue pack' },
  };
  return { screenObjectId: 'projection-screen', lensObjectId: 'projector-main', viewerObjectId: null, input };
}
