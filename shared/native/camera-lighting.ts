import { z } from 'zod';
import { cameraParamsSchema } from '../lens/film/schema';
import { fixtureParamsSchema, lightingPositionParamsSchema } from '../lens/stage/schema';
import { vectorSchema, type SceneObject } from '../scene';

const sourcePose = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  position: vectorSchema,
  rotation: vectorSchema,
  visible: z.boolean(),
});

const cameraLightingSchema = z.object({
  cameras: z.array(sourcePose.extend({ optics: cameraParamsSchema }).strict()),
  fixtures: z.array(sourcePose.extend({ lighting: fixtureParamsSchema }).strict()),
  positions: z.array(sourcePose.extend({ support: lightingPositionParamsSchema }).strict()),
}).strict();

export function normalizeFrozenCameraLighting(raw: unknown) {
  if (raw === undefined) return undefined;
  const { cameras, fixtures, positions } = cameraLightingSchema.parse(raw);
  const entries = [...cameras, ...fixtures, ...positions];
  if (new Set(entries.map(entry => entry.id)).size !== entries.length) {
    throw new Error('Duplicate frozen camera or lighting identity');
  }
  const mountIds = new Set(positions.map(position => position.id));
  for (const fixture of fixtures) {
    const mount = fixture.lighting.positionId;
    if (mount !== null && !mountIds.has(mount)) {
      throw new Error(`Frozen light ${fixture.id} references missing lighting position ${mount}`);
    }
  }
  if (!entries.length) return undefined;
  // Scene poses are absolute in SOURCE_FRAME. Fixture position IDs describe a
  // mounting relationship and do not introduce a second coordinate transform.
  const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return { cameras: cameras.sort(byId), fixtures: fixtures.sort(byId), positions: positions.sort(byId) };
}

export function snapshotCameraLighting(objects: SceneObject[]) {
  const cameras = [];
  const fixtures = [];
  const positions = [];
  for (const { id, name, kind, position, rotation, visible, params } of objects) {
    const pose = { id, name, position, rotation, visible };
    if (kind === 'camera') cameras.push({ ...pose, optics: params });
    if (kind === 'fixture') fixtures.push({ ...pose, lighting: params });
    if (kind === 'lighting_position') positions.push({ ...pose, support: params });
  }
  return { cameras, fixtures, positions };
}
