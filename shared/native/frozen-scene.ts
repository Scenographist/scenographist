import { z } from 'zod';
import { colliders } from '../lens/games/collision';
import { effectiveMaterialKey, materialSchema, paletteOf, sizeSchema, vectorSchema, type Scene, type SceneObject } from '../scene';

/**
 * The scene objects beside the native composition in a sealed take (#374):
 * each object with its pose, the SHA-256 of every uploaded or generated file
 * it needs, the textures inside those files, and the collision shapes.
 * Cameras, lights and lighting positions are in `cameraLighting` instead.
 */
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const storedFile = { sha256, byteLength: z.number().int().positive(), mediaType: z.string().min(1).max(200) };
const objectSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  kind: z.string().min(1).max(100),
  parentId: z.string().max(100).nullable(),
  position: vectorSchema,
  rotation: vectorSchema,
  size: sizeSchema,
  visible: z.boolean(),
  provenance: z.enum(['exact', 'visual only']),
  /** Params with every storage key replaced by `sha256:<digest>`, or null in a proxy. */
  params: z.record(z.string(), z.unknown()),
  materialId: z.string().nullable(),
  /** `authored`: drawn from kind, size and params. `file`: needs the listed files. `proxy`: a box of `size`, chosen by the designer. */
  fidelity: z.enum(['authored', 'file', 'proxy']),
  files: z.array(z.object({ role: z.string().min(1), sha256 }).strict()),
}).strict();
const frozenSceneSchema = z.object({
  objects: z.array(objectSchema),
  files: z.array(z.object({
    ...storedFile,
    textures: z.array(z.object({ image: z.number().int().nonnegative(), ...storedFile }).strict()),
  }).strict()),
  materials: z.array(materialSchema),
  collision: z.array(z.object({
    objectId: z.string(), shape: z.enum(['box', 'wedge']), position: vectorSchema, rotation: vectorSchema, size: sizeSchema, visualOnly: z.boolean(),
  }).strict()),
}).strict();
export type FrozenScene = z.infer<typeof frozenSceneSchema>;
export type FrozenSceneFile = FrozenScene['files'][number];

const elsewhere = new Set(['camera', 'fixture', 'lighting_position']);
const isKey = (value: unknown): value is string => typeof value === 'string' && value.startsWith('users/');
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Storage keys an object needs: its asset, and any key inside its params (a world's splat, a split mesh). */
export function objectFileKeys(object: Pick<SceneObject, 'asset' | 'params'>): { role: string; key: string }[] {
  const found: { role: string; key: string }[] = object.asset ? [{ role: 'asset', key: object.asset }] : [];
  const visit = (value: unknown, at: string): void => {
    if (isKey(value)) found.push({ role: at, key: value });
    else if (value !== null && typeof value === 'object') for (const [name, item] of Object.entries(value)) visit(item, `${at}.${name}`);
  };
  visit(object.params, 'params');
  return found.sort((a, b) => order(a.role, b.role));
}

/** Objects that need a file, in scene order. */
export const objectsWithFiles = (scene: Pick<Scene, 'objects'>) =>
  scene.objects.filter(object => !elsewhere.has(object.kind) && objectFileKeys(object).length > 0);

/** A world with no file: it is empty, still being made, or its run failed. */
export const unmadeWorlds = (scene: Pick<Scene, 'objects'>) =>
  scene.objects.filter(object => object.kind === 'world' && objectFileKeys(object).length === 0);

/** Objects whose shape is only recorded: the source is in another program. */
const SOURCE_ONLY = new Set(['source-element']);

export interface TakeContents { files: string[]; described: string[]; recorded: string[]; boxes: string[]; absent: string[] }
/** Names what a frozen scene keeps and what it lacks. `snapshot` is the take's own saved scene. */
export function takeContents(scene: FrozenScene | undefined, cameraLighting: { [list in 'cameras' | 'fixtures' | 'positions']: { id: string; name: string }[] } | undefined, snapshot: Pick<Scene, 'objects'>): TakeContents {
  const out: TakeContents = { files: [], described: [], recorded: [], boxes: [], absent: [] };
  const rig = cameraLighting ? [...cameraLighting.cameras, ...cameraLighting.fixtures, ...cameraLighting.positions] : [];
  const kept = new Map((scene?.objects ?? []).map(object => [object.id, object]));
  for (const object of scene?.objects ?? []) {
    // A part without its own file is a piece of its parent's file.
    const partOf = object.kind === 'part' && object.fidelity === 'authored' ? kept.get(object.parentId ?? '')?.fidelity ?? 'none' : null;
    const row = object.fidelity === 'proxy' ? out.boxes
      : object.fidelity === 'file' || partOf === 'file' ? out.files
        : partOf !== null || object.kind === 'world' ? out.absent
          : SOURCE_ONLY.has(object.kind) ? out.recorded : out.described;
    row.push(object.name);
  }
  out.described.push(...rig.map(item => item.name));
  const known = new Set([...Array.from(kept.keys()), ...rig.map(item => item.id)]);
  out.absent.push(...snapshot.objects.filter(object => !known.has(object.id)).map(object => object.name));
  return out;
}

/** `files` maps each storage key to its verified file. Every key of an object outside `proxies` must be there. */
export function freezeScene(scene: Scene, files: ReadonlyMap<string, FrozenSceneFile>, proxies: ReadonlySet<string>): FrozenScene | undefined {
  const drawn = scene.objects.filter(object => !elsewhere.has(object.kind));
  if (!drawn.length) return undefined;
  const palette = new Map((paletteOf(scene)?.materials ?? []).map(material => [material.id, material]));
  const usedFiles = new Map<string, FrozenSceneFile>(), usedMaterials = new Map<string, z.infer<typeof materialSchema>>();
  const objects = drawn.map(object => {
    const proxy = proxies.has(object.id), needed = objectFileKeys(object);
    const digest = (key: string) => {
      const file = files.get(key);
      if (!file) throw new Error(`The file of ${object.name} was not frozen`);
      usedFiles.set(file.sha256, file);
      return file.sha256;
    };
    const rewrite = (value: unknown): unknown =>
      isKey(value) ? (proxy ? null : `sha256:${digest(value)}`)
        : Array.isArray(value) ? value.map(rewrite)
          : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, rewrite(item)]))
            : value;
    const materialId = effectiveMaterialKey(scene, object), material = materialId === null ? undefined : palette.get(materialId);
    if (material) usedMaterials.set(material.id, material);
    return {
      id: object.id, name: object.name, kind: object.kind, parentId: object.parentId,
      position: object.position, rotation: object.rotation, size: object.size, visible: object.visible, provenance: object.provenance,
      params: rewrite(object.params) as Record<string, unknown>,
      materialId,
      fidelity: proxy ? 'proxy' as const : needed.length ? 'file' as const : 'authored' as const,
      files: proxy ? [] : needed.map(({ role, key }) => ({ role, sha256: digest(key) })),
    };
  });
  return normalizeFrozenScene({ objects, files: Array.from(usedFiles.values()), materials: Array.from(usedMaterials.values()), collision: colliders(scene.objects) });
}

/** Check the shape and the links, and put every unordered list in ID order. */
export function normalizeFrozenScene(raw: unknown): FrozenScene | undefined {
  if (raw === undefined) return undefined;
  const { objects, files, materials, collision } = frozenSceneSchema.parse(raw);
  const known = new Set(files.map(file => file.sha256)), used = new Set(objects.flatMap(object => object.files.map(file => file.sha256)));
  const ids = new Set(objects.map(object => object.id));
  if (ids.size !== objects.length || known.size !== files.length) throw new Error('Duplicate frozen scene identity');
  for (const object of objects) {
    if ((object.fidelity === 'file') !== object.files.length > 0) throw new Error(`Frozen object ${object.id} does not match its fidelity`);
    if (object.files.some(file => !known.has(file.sha256))) throw new Error(`Frozen object ${object.id} names a file that is not listed`);
  }
  if (used.size !== known.size) throw new Error('A frozen file belongs to no object');
  if (collision.some(shape => !ids.has(shape.objectId))) throw new Error('A frozen collision shape belongs to no object');
  return {
    objects: objects.sort((a, b) => order(a.id, b.id)),
    files: files.sort((a, b) => order(a.sha256, b.sha256)),
    materials: materials.sort((a, b) => order(a.id, b.id)),
    // Stable: the pieces of one wall keep their order.
    collision: collision.sort((a, b) => order(a.objectId, b.objectId)),
  };
}
