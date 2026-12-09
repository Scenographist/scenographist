/** Additive scene binding for #135; calculations remain the existing AV core. */
import { z } from 'zod';
import type { Scene, SceneObject, SceneOp } from '../../scene';
import { avInspectorInputSchema, inspectAv, type AvInspectorInput } from './av-inspector';
import { experienceOf } from './saved';
export const AV_KEY = 'lens-av';
const id = z.string().min(1).max(100).refine(v => !!v.trim(), 'Object IDs must not be empty').nullable();
export const savedAvSchema = z.object({
  version: z.literal(1), units: z.literal('m'),
  screenObjectId: id, lensObjectId: id, viewerObjectId: id,
  zoneId: id, routeId: id, input: avInspectorInputSchema,
}).strict();
export type SavedAv = z.infer<typeof savedAvSchema>;
export type AvRole = 'screen' | 'lens' | 'viewer';
export function emptyAv(): SavedAv {
  return { version: 1, units: 'm', screenObjectId: null, lensObjectId: null, viewerObjectId: null, zoneId: null, routeId: null,
    input: { screenWidthM: { state: 'missing' }, screenHeightM: { state: 'missing' }, screenPlacement: { state: 'missing' },
      lensThrowRatio: { state: 'missing' }, lensPosition: { state: 'missing' }, viewerEye: { state: 'missing' }, ceilingHeightM: { state: 'missing' } } };
}
export function avOf(scene: Pick<Scene, 'settings'>): SavedAv | null {
  const raw = scene.settings[AV_KEY];
  return raw == null ? null : savedAvSchema.parse(raw);
}
export function avOp(value: SavedAv | null): SceneOp { return { type: 'set scene setting', key: AV_KEY, value }; }
/** Scene positions are world-space box centres; no parent transform or eye offset is inferred. */
function generated(scene: Pick<Scene, 'objects'>, object: SceneObject): boolean {
  const seen = new Set<string>(), byId = new Map(scene.objects.map(o => [o.id, o])); let current: SceneObject | undefined = object;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.provenance === 'visual only' || current.asset || current.kind === 'part') return true;
    current = byId.get(current.parentId ?? '');
  }
  return false;
}
const fields = { screen: ['screenWidthM', 'screenHeightM', 'screenPlacement'], lens: ['lensPosition'], viewer: ['viewerEye'] } as const;
const binding = { screen: 'screenObjectId', lens: 'lensObjectId', viewer: 'viewerObjectId' } as const;
function objectValues(object: SceneObject) {
  return { screenWidthM: object.size.width, screenHeightM: object.size.height,
    screenPlacement: { position: object.position, rotationDegrees: object.rotation }, lensPosition: object.position, viewerEye: object.position };
}
export function bindAvObject(raw: SavedAv, scene: Pick<Scene, 'objects'>, role: AvRole, objectId: string | null): SavedAv {
  const next = structuredClone(raw), object = scene.objects.find(o => o.id === objectId);
  if (objectId && !object) throw new Error('Selected AV object no longer exists');
  // Optical evidence belongs to the selected device, not the previous position.
  if (role === 'lens' && next.lensObjectId !== objectId) next.input.lensThrowRatio = { state: 'missing' };
  next[binding[role]] = objectId;
  const values = object && objectValues(object);
  for (const key of fields[role]) {
    // Correlated heterogeneous input fields are validated by the shared schema below.
    Reflect.set(next.input, key, object ? { state: 'assumed', value: values![key], source: generated(scene, object) ? 'generated' : 'drawing', reference: `Assigned scene object ${object.id}; not a site measurement` } : { state: 'missing' });
  }
  return savedAvSchema.parse(next);
}
/** Resolve against the current scene, never a stale saved dimension or generated measurement. */
export function resolveAvInput(raw: SavedAv, scene: Pick<Scene, 'objects'>): AvInspectorInput {
  const input = structuredClone(raw.input);
  if (!scene.objects.some(o => o.id === raw.lensObjectId)) input.lensThrowRatio = { state: 'missing' };
  for (const role of ['screen', 'lens', 'viewer'] as const) {
    const object = scene.objects.find(o => o.id === raw[binding[role]]);
    for (const key of fields[role]) {
      const previous = input[key];
      const value = object && objectValues(object)[key];
      const changed = previous.state !== 'missing' && JSON.stringify(previous.value) !== JSON.stringify(value);
      Reflect.set(input, key, !object || previous.state === 'missing' ? { state: 'missing' } : {
        ...previous, value, ...(generated(scene, object) ? { state: 'assumed', source: 'generated', reference: `Visual-only source object ${object.id}; assigned box geometry` } : changed && previous.state === 'measured' ? { state: 'assumed', source: 'drawing', reference: `Scene geometry changed since measurement: ${previous.reference}`.slice(0, 1000) } : {}),
      });
    }
  }
  return avInspectorInputSchema.parse(input);
}
/** Canonical handoff for #136/#140. Display conversions must not rewrite this payload. */
export function avEvidenceHandoff(scene: Scene, setup = avOf(scene)) {
  if (!setup) return null;
  const source = JSON.stringify(savedAvSchema.parse(setup)) === JSON.stringify(avOf(scene)) ? 'saved' as const : 'preview' as const;
  const report = inspectAv(resolveAvInput(setup, scene)), plan = experienceOf(scene);
  const unresolvedReferences = [
    ...(setup.zoneId && !plan?.zones.some(z => z.id === setup.zoneId) ? [{ input: 'zoneId', question: 'Selected zone is missing', blocks: [] as string[] }] : []),
    ...(setup.routeId && !plan?.routes.some(r => r.id === setup.routeId) ? [{ input: 'routeId', question: 'Selected route is missing', blocks: [] as string[] }] : []),
  ];
  return { version: 1 as const, source, sceneId: scene.id, revision: scene.revision, units: { length: 'm' as const, angle: 'degrees' as const },
    bindings: { screenObjectId: setup.screenObjectId, lensObjectId: setup.lensObjectId, viewerObjectId: setup.viewerObjectId, zoneId: setup.zoneId, routeId: setup.routeId },
    ...report, unresolved: [...report.unresolved, ...unresolvedReferences] };
}
