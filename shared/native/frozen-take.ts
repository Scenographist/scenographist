import { SOURCE_FRAME } from '../export/take-publication';
import { emptyScore48, versionedScoreSchema } from '../playback/score48';
import { TICKS_PER_SECOND } from '../playback/ticks';
import type { SceneMaterial } from '../scene';
import { normalizeFrozenCameraLighting } from './camera-lighting';
import { composeNativeWorld, type NativeComposition } from './composition';
import { normalizeFrozenScene } from './frozen-scene';
import { nativeArtifacts } from './glb';
import { canonicalNativeJson, nativeDigest, NATIVE_EVALUATOR, type Vec3 } from './recipe';

export const NATIVE_TAKE_CONTRACT = 'scenographist.native-world-take/v1';
export const COMPILED_NATIVE_TAKE = 'scenographist.compiled-native-world-take/v1';
/** The same projection with the scene's other objects and their files (#374). */
export const COMPILED_NATIVE_TAKE_V2 = 'scenographist.compiled-native-world-take/v2';
export interface NativeTakeSource {
  projectId: string;
  sceneId: string;
  takeId: string;
  sceneRevision: number;
}

/** Stands in for the composition of a take whose scene has no native parts. */
export const NO_NATIVE_PARTS: NativeComposition = { version: 1, units: 'm', id: 'no-native-parts', revision: 0, definitions: [], instances: [] };

const encode = (value: unknown) => new TextEncoder().encode(canonicalNativeJson(value));

function ordered<T extends { id: string }>(rows: T[]) {
  return [...rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function parseFrozenScore(raw: unknown) {
  const parsed = versionedScoreSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new Error('Invalid or unsupported frozen playback score');
}

interface FrozenScoreFile {
  version: 1 | 2;
  ticksPerSecond: number;
  sha256: string;
  byteLength: number;
  mediaType: 'application/json';
}

export async function buildFrozenNativeTake(
  source: NativeTakeSource,
  raw: unknown,
  materials: SceneMaterial[],
  options: { cameraLighting?: unknown; score?: unknown; scene?: unknown } = {},
) {
  const score = options.score == null ? undefined : parseFrozenScore(options.score);
  const { world } = composeNativeWorld(raw);
  const scene = normalizeFrozenScene(options.scene);
  if (!scene?.objects.length && !world.instances.some(instance => instance.definitionId !== null)) throw new Error('The frozen composition has no native geometry');
  const composition: NativeComposition = { ...world, definitions: ordered(world.definitions), instances: ordered(world.instances) };
  const files = new Map<string, Uint8Array>();
  const definitions = await Promise.all(composition.definitions.map(async recipe => {
    const asset = await nativeArtifacts(recipe);
    files.set(asset.recipeSha256, asset.recipeBytes);
    files.set(asset.meshSha256, asset.bytes);
    return {
      id: recipe.id,
      revision: recipe.revision,
      recipe: { sha256: asset.recipeSha256, byteLength: asset.recipeBytes.byteLength, mediaType: 'application/json' },
      mesh: { sha256: asset.meshSha256, byteLength: asset.bytes.byteLength, mediaType: 'model/gltf-binary' },
      features: asset.features,
      bounds: asset.bounds,
      volumeM3: asset.volumeM3,
      provenance: asset.provenance,
      fidelity: asset.fidelity,
    };
  }));
  const used = new Set(composition.instances.flatMap(instance => Object.values(instance.materialOverrides)));
  const palette = ordered(materials.filter(material => used.has(material.id)));
  const known = new Set(palette.map(material => material.id));
  if (Array.from(used).some(id => id !== null && !known.has(id))) throw new Error('The frozen composition has an unresolved material override');
  let scoreFile: FrozenScoreFile | undefined;
  if (score) {
    const bytes = encode(score);
    const sha256 = await nativeDigest(bytes);
    files.set(sha256, bytes);
    scoreFile = {
      version: score.version,
      ticksPerSecond: score.version === 2 ? score.ticksPerSecond : TICKS_PER_SECOND,
      sha256, byteLength: bytes.byteLength, mediaType: 'application/json',
    };
  }
  const cameraLighting = normalizeFrozenCameraLighting(options.cameraLighting);
  const manifest = {
    contract: NATIVE_TAKE_CONTRACT,
    scope: 'native-composition' as const,
    frame: SOURCE_FRAME,
    evaluator: NATIVE_EVALUATOR,
    source,
    composition,
    materials: palette,
    definitions,
    ...(cameraLighting ? { cameraLighting } : {}),
    ...(scoreFile && { score: scoreFile }),
    ...(scene && { scene }),
  };
  const bytes = encode(manifest);
  return { manifest, bytes, digest: await nativeDigest(bytes), files, score };
}

export type FrozenNativeManifest = Awaited<ReturnType<typeof buildFrozenNativeTake>>['manifest'];

/** Historical manifests lack a score reference. Supply a virtual empty score on read. */
export async function readFrozenNativeScore(
  manifest: FrozenNativeManifest,
  read: (sha256: string) => Promise<Uint8Array | null>,
) {
  if (!manifest.score) return emptyScore48();
  const file = manifest.score;
  const bytes = await read(file.sha256);
  if (!bytes || bytes.byteLength !== file.byteLength || await nativeDigest(bytes) !== file.sha256) {
    throw new Error('Frozen playback score is missing or corrupt');
  }
  const score = parseFrozenScore(JSON.parse(new TextDecoder().decode(bytes)));
  if (score.version !== file.version ||
      (score.version === 2 ? score.ticksPerSecond : TICKS_PER_SECOND) !== file.ticksPerSecond ||
      await nativeDigest(encode(score)) !== file.sha256) {
    throw new Error('Frozen playback score does not match its manifest');
  }
  return score;
}

export function nativeWorldPoint(matrix: number[], [x, y, z]: Vec3): Vec3 {
  return [0, 1, 2].map(i => matrix[i] * x + matrix[4 + i] * y + matrix[8 + i] * z + matrix[12 + i]) as Vec3;
}

/** Verify the immutable source and every distinct input before deriving projections.
 * Each instance retains its local transform and uses one shared mesh with distinct
 * material overrides. This renderer-neutral projection covers native composition.
 */
export async function compileFrozenNativeTake(
  manifest: FrozenNativeManifest,
  expectedDigest: string,
  read: (sha256: string) => Promise<Uint8Array | null>,
  intact: (file: { sha256: string; byteLength: number }) => Promise<boolean> = async file => {
    const bytes = await read(file.sha256);
    return !!bytes && bytes.byteLength === file.byteLength && await nativeDigest(bytes) === file.sha256;
  },
) {
  const score = manifest.score ? await readFrozenNativeScore(manifest, read) : undefined;
  const sealed = await buildFrozenNativeTake(manifest.source, manifest.composition, manifest.materials, {
    cameraLighting: manifest.cameraLighting,
    score,
    scene: manifest.scene,
  });
  if (sealed.digest !== expectedDigest || await nativeDigest(encode(manifest)) !== expectedDigest) {
    throw new Error('Native take manifest does not match its frozen digest or evaluator');
  }
  for (const [hash, expected] of Array.from(sealed.files)) {
    if (hash === manifest.score?.sha256) continue;
    const stored = await read(hash);
    if (!stored || stored.byteLength !== expected.byteLength || await nativeDigest(stored) !== hash) {
      throw new Error(`Frozen input is missing or corrupt: ${hash}`);
    }
  }
  for (const file of sealed.manifest.scene?.files ?? []) {
    if (!await intact(file)) throw new Error(`Frozen input is missing or corrupt: ${file.sha256}`);
  }
  const opened = composeNativeWorld(sealed.manifest.composition);
  const definitions = new Map(sealed.manifest.definitions.map(definition => [definition.id, definition]));
  const recipes = new Map(opened.world.definitions.map(recipe => [recipe.id, recipe]));
  const instances = opened.instances.map(instance => {
    const id = instance.definitionId;
    const def = id === null ? undefined : definitions.get(id);
    const recipe = id === null ? undefined : recipes.get(id);
    let openingCorners: Vec3[] | null = null;
    if (recipe?.kind === 'frame') {
      const halfWidth = recipe.openingWidth / 2;
      const bottom = (recipe.height - recipe.openingHeight) / 2;
      const top = bottom + recipe.openingHeight;
      const local: Vec3[] = [[-halfWidth, bottom, 0], [halfWidth, bottom, 0], [halfWidth, top, 0], [-halfWidth, top, 0]];
      openingCorners = local.map(corner => nativeWorldPoint(instance.worldMatrix, corner));
    }
    return {
      ...instance,
      mesh: def?.mesh ?? null,
      parts: def?.features.map(feature => ({
        featureId: feature.id,
        name: instance.partEdits?.[feature.id]?.name ?? feature.name,
        locked: instance.partEdits?.[feature.id]?.locked ?? false,
        parentFeatureId: feature.parentFeatureId,
        materialSlotId: feature.materialSlotId,
        materialOverride: instance.materialOverrides[feature.id] ?? null,
      })) ?? [],
      openingCorners,
    };
  });
  const compiled = {
    contract: sealed.manifest.scene ? COMPILED_NATIVE_TAKE_V2 : COMPILED_NATIVE_TAKE,
    takeDigest: expectedDigest,
    frame: SOURCE_FRAME,
    source: manifest.source,
    materials: sealed.manifest.materials,
    definitions: sealed.manifest.definitions,
    ...(sealed.manifest.cameraLighting ? { cameraLighting: sealed.manifest.cameraLighting } : {}),
    instances,
    ...(sealed.manifest.score && { score: sealed.manifest.score }),
    ...(sealed.manifest.scene && { scene: sealed.manifest.scene }),
  };
  const bytes = encode(compiled);
  return { compiled, bytes, digest: await nativeDigest(bytes) };
}
