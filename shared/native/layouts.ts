/**
 * Starting layouts made only from the starter kit (#373, #379): an exhibition
 * entrance with a visitor route, a modular game corridor, and a film flat with
 * two marked cameras. Metres, +Y up, and no hosted service. Repeated pieces
 * share one definition, and each layout is one group, so it moves as one.
 * Planning geometry only: nothing here says a layout is safe to build or walk.
 */
import { newObject, defaultCamera } from '../equipment/place';
import { filmSettings, type CameraParams, type Shot } from '../lens/film/schema';
import { experienceOf, experienceOp, newExperience } from '../lens/experience/saved';
import type { Scene, SceneOp } from '../scene';
import { NATIVE_COMPOSITION_KEY, type NativeComposition } from './composition';
import type { NativeRecipe, Vec3 } from './recipe';

type Instance = NativeComposition['instances'][number];
export const NATIVE_LAYOUTS = {
  exhibition: { label: 'Exhibition entrance', size: { width: 6, depth: 8, height: 2.6 }, adds: 'with a display area and visitor route' },
  corridor: { label: 'Game corridor', size: { width: 4.2, depth: 8.1, height: 2.5 }, adds: 'in modules, with one corner' },
  film: { label: 'Film flat', size: { width: 3.1, depth: 3, height: 2.7 }, adds: 'with two cameras and shots' },
} as const;
export type NativeLayout = keyof typeof NATIVE_LAYOUTS;

/** Why a layout does not fit this scene, or null. */
export function layoutProblem(kind: NativeLayout, { bounds }: Pick<Scene, 'bounds'>): string | null {
  const { label, size } = NATIVE_LAYOUTS[kind];
  return bounds.width < size.width || bounds.depth < size.depth || bounds.height < size.height
    ? `${label} needs a scene of at least ${size.width} × ${size.depth} m, ${size.height} m high.` : null;
}

/** One batch, so a layout is saved whole or not at all. */
export function nativeLayoutOps(kind: NativeLayout, scene: Pick<Scene, 'settings' | 'objects' | 'bounds'>, newId: () => string): { ops: SceneOp[]; rootId: string } {
  const saved = scene.settings[NATIVE_COMPOSITION_KEY] as NativeComposition | undefined;
  const definitions: NativeRecipe[] = [], instances: Instance[] = [];
  const define = (shape: 'panel' | 'platform', name: string, width: number, height: number, depth: number) => {
    const id = newId();
    definitions.push({ version: 1, units: 'm', id, revision: 0, kind: shape, name, width, height, depth });
    return id;
  };
  const place = (definitionId: string | null, parentId: string | null, position: Vec3, yaw = 0) => {
    const id = newId();
    instances.push({ id, definitionId, parentId, position, rotation: [0, yaw, 0], locked: false, materialOverrides: {} });
    return id;
  };
  const ops: SceneOp[] = [];
  let rootId: string;

  if (kind === 'exhibition') {
    rootId = place(null, null, [0, 0, 1]);
    const wall = define('panel', 'Entrance wall', 2, 2.6, 0.1);
    place(wall, rootId, [-2, 0, 0]);
    place(wall, rootId, [2, 0, 0]);
    // Lies on nothing: it spans the 2 m doorway, 2.2 m clear.
    place(define('panel', 'Entrance header', 2, 0.4, 0.1), rootId, [0, 2.2, 0]);
    const plinth = define('platform', 'Plinth', 0.5, 0.9, 0.5);
    place(plinth, rootId, [-1.8, 0, -1.2]);
    place(plinth, rootId, [1.8, 0, -1.2]);
    place(define('panel', 'Display wall', 3, 2.2, 0.1), rootId, [0, 0, -3.4]);
    const plan = structuredClone(experienceOf(scene) ?? newExperience(scene, 'exhibition-event'));
    const points = [[0, 4], [0, 1], [0, -1.4], [2.4, -1.4], [2.4, -4]].map(([x, z]) => ({ x, z }));
    // The room behind the entrance, so Studio opens on the plan and not on how to draw a first zone.
    const zone = newId();
    plan.zones.push({ id: zone, name: 'Display area', kind: 'experience', objectIds: [], notes: '',
      outline: [[-3, 1], [3, 1], [3, -4], [-3, -4]].map(([x, z]) => ({ x, z })) });
    plan.routes.push({
      id: newId(), name: 'Visitor route', points, targetWidthM: 1.2, assumedSpeedMps: null,
      waypointIds: points.map(newId), segmentIds: points.slice(1).map(newId), zoneIds: [zone], stopIds: [newId()],
    });
    ops.push(experienceOp(plan));
  } else if (kind === 'corridor') {
    rootId = place(null, null, [-1, 0, 3.05]);
    const wall = define('panel', 'Corridor wall', 2, 2.5, 0.1);
    // Two walls with 2 m clear between them. Every module is the same group.
    const module = (position: Vec3, yaw: number) => {
      const group = place(null, rootId, position, yaw);
      place(wall, group, [-1.05, 0, 0], 90);
      place(wall, group, [1.05, 0, 0], 90);
    };
    for (const z of [0, -2, -4]) module([0, 0, z], 0);
    place(wall, rootId, [-1.05, 0, -6], 90);
    place(define('panel', 'Corridor end', 2.1, 2.5, 0.1), rootId, [0.05, 0, -7.05]);
    module([2.1, 0, -6], 90);
  } else {
    rootId = place(null, null, [0, 0, 0]);
    const flat = newId();
    definitions.push({ version: 1, units: 'm', id: flat, revision: 0, kind: 'frame', name: 'Window flat',
      width: 3, height: 2.7, depth: 0.1, openingWidth: 1.2, openingHeight: 1.2 });
    place(flat, rootId, [0, 0, -1.4]);
    place(define('panel', 'Side flat', 3, 2.7, 0.1), rootId, [-1.55, 0, 0.05], 90);
    const table = { x: 0.3, z: -0.2 };
    place(define('platform', 'Table', 1.2, 0.75, 0.7), rootId, [table.x, 0, table.z]);
    const { shots } = filmSettings(scene);
    const marks: [string, Shot['size'], number, { x: number; z: number }][] = [
      ['Wide', 'WS', 24, { x: 0.3, z: 4 }], ['Close', 'CU', 85, { x: 2.2, z: 1.2 }],
    ];
    const added = marks.map(([name, size, focalLength, at], i): Shot => {
      const dx = table.x - at.x, dz = table.z - at.z, id = newId(), y = 1.5;
      ops.push({ type: 'add', object: newObject({
        id, kind: 'camera', name: `Camera mark · ${name}`, group: 'cameras',
        params: { ...defaultCamera, focalLength, focusDistance: Math.hypot(dx, dz) } satisfies CameraParams,
        position: { x: at.x, y, z: at.z }, rotation: { x: 0, y: (Math.atan2(-dx, -dz) * 180) / Math.PI || 0, z: 0 },
        size: { width: 0.2, depth: 0.32, height: 0.18 },
      }) });
      return { id: newId(), number: shots.length + i + 1, cameraId: id, size, lens: focalLength, cameraHeight: y, movement: 'static', notes: '', thumbnail: null, dolly: null };
    });
    ops.push({ type: 'set scene setting', key: 'lens-film', value: { shots: [...shots, ...added] } });
  }

  const value: NativeComposition = {
    version: 1, units: 'm', id: saved?.id ?? newId(), revision: (saved?.revision ?? -1) + 1,
    definitions: [...(saved?.definitions ?? []), ...definitions], instances: [...(saved?.instances ?? []), ...instances],
  };
  return { ops: [{ type: 'set scene setting', key: NATIVE_COMPOSITION_KEY, value }, ...ops], rootId };
}
