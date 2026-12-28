import { paletteOf, type Scene } from '../../shared/scene';
import { snapshotCameraLighting } from '../../shared/native/camera-lighting';
import { NATIVE_COMPOSITION_KEY } from '../../shared/native/composition';
import { freezeScene } from '../../shared/native/frozen-scene';
import { buildFrozenNativeTake, compileFrozenNativeTake, NATIVE_TAKE_CONTRACT, NO_NATIVE_PARTS, readFrozenNativeScore, type FrozenNativeManifest } from '../../shared/native/frozen-take';
import { nativeDigest } from '../../shared/native/recipe';
import { PLAYBACK_SETTINGS_KEY } from '../../shared/playback/score';
import { resolveTargets, snapshotTargets } from '../../shared/playback/targets';
import type { Env } from '../env';
import { ApiError, notFound } from '../lib/errors';
import { freezeSceneFiles, frozenFileIntact, openFrozenFile } from './native-take-files';
import { ownedTake } from './takes';
import { nativeTakeProjectPrefix } from './projectFiles';

const version = 'native-world-take-v1';
const digestPattern = /^[a-f0-9]{64}$/;
const fileKey = (prefix: string, digest: string) => `${prefix}/files/${digest}`;

async function takeContext(env: Env, userId: string, takeId: string) {
  const take = await ownedTake(env, userId, takeId);
  const snapshot = JSON.parse(take.snapshot) as Scene;
  const prefix = `${nativeTakeProjectPrefix(userId, snapshot.projectId)}${take.id}/${version}`;
  const source = { projectId: snapshot.projectId, sceneId: take.scene_id, takeId: take.id, sceneRevision: take.scene_revision };
  return { snapshot, prefix, source };
}

async function verifiedFile(env: Env, key: string, digest: string, expectedBytes?: number) {
  const object = await env.BUCKET.get(key);
  if (!object || (expectedBytes !== undefined && object.size !== expectedBytes)) {
    throw new ApiError(409, `Frozen input is missing or has the wrong length: ${digest}`);
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (await nativeDigest(bytes) !== digest) throw new ApiError(409, `Frozen input is corrupt: ${digest}`);
  return bytes;
}

async function loadManifest(env: Env, context: Awaited<ReturnType<typeof takeContext>>) {
  const key = `${context.prefix}/manifest.json`;
  const object = await env.BUCKET.get(key);
  if (!object) throw notFound('Native take has not been sealed');
  const digest = object.customMetadata?.sha256;
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (!digest || !digestPattern.test(digest) || await nativeDigest(bytes) !== digest) {
    throw new ApiError(409, 'Frozen manifest is corrupt');
  }
  const manifest = JSON.parse(new TextDecoder().decode(bytes)) as FrozenNativeManifest;
  if (manifest.contract !== NATIVE_TAKE_CONTRACT || Object.entries(context.source).some(([key, value]) =>
    manifest.source[key as keyof typeof context.source] !== value)) {
    throw new ApiError(409, 'Frozen manifest has the wrong take identity');
  }
  return { manifest, digest };
}

/** `proxies` names the objects the designer chose to freeze as a plain box instead of their file. */
export async function sealNativeTake(env: Env, userId: string, takeId: string, proxies: string[] = []) {
  const context = await takeContext(env, userId, takeId);
  const key = `${context.prefix}/manifest.json`;
  const chosen = new Set(proxies);
  if (await env.BUCKET.head(key)) {
    const sealed = await loadManifest(env, context);
    const boxes = new Set(sealed.manifest.scene?.objects.filter(object => object.fidelity === 'proxy').map(object => object.id));
    if (chosen.size && (chosen.size !== boxes.size || [...chosen].some(id => !boxes.has(id)))) {
      throw new ApiError(409, 'This take is already frozen. Save a new take to choose other boxes.');
    }
    return sealed;
  }
  const raw = context.snapshot.settings[NATIVE_COMPOSITION_KEY];
  const files = await freezeSceneFiles(env, userId, context.snapshot, chosen);
  const scene = freezeScene(context.snapshot, files, chosen);
  if (raw === undefined && !scene) throw new ApiError(422, 'This take has no objects to freeze');
  let result: Awaited<ReturnType<typeof buildFrozenNativeTake>>;
  try {
    result = await buildFrozenNativeTake(context.source, raw ?? NO_NATIVE_PARTS, paletteOf(context.snapshot)?.materials ?? [], {
      cameraLighting: snapshotCameraLighting(context.snapshot.objects),
      score: context.snapshot.settings[PLAYBACK_SETTINGS_KEY],
      scene,
    });
    if (result.score) {
      const { targets } = snapshotTargets(context.snapshot);
      const nativeObjects = result.manifest.composition.instances.map(instance => instance.id);
      const resolution = resolveTargets(result.score, { targets: { ...targets, object: new Set([...targets.object, ...nativeObjects]) } });
      if (!resolution.ok) {
        const { target } = resolution.dangling[0];
        throw new Error(`Missing frozen playback target ${target.kind}/${target.id}`);
      }
    }
  } catch (error) {
    throw new ApiError(422, error instanceof Error ? error.message : 'Invalid frozen native composition');
  }
  // Write each content-addressed file before publishing the immutable manifest.
  // An interrupted attempt can replay the same writes, and may not replace bytes.
  for (const [digest, bytes] of result.files) {
    const assetKey = fileKey(context.prefix, digest);
    const stored = await env.BUCKET.put(assetKey, Uint8Array.from(bytes), { onlyIf: { etagDoesNotMatch: '*' } });
    if (!stored) await verifiedFile(env, assetKey, digest, bytes.byteLength);
  }
  const stored = await env.BUCKET.put(key, Uint8Array.from(result.bytes), {
    onlyIf: { etagDoesNotMatch: '*' },
    customMetadata: { sha256: result.digest },
    httpMetadata: { contentType: 'application/json' },
  });
  const sealed = stored ? { manifest: result.manifest, digest: result.digest } : await loadManifest(env, context);
  if (sealed.digest !== result.digest) throw new ApiError(409, 'This take already has a different immutable manifest');
  return sealed;
}

export async function readNativeTake(env: Env, userId: string, takeId: string) {
  const context = await takeContext(env, userId, takeId);
  return loadManifest(env, context);
}

export async function readNativeTakeScore(env: Env, userId: string, takeId: string) {
  const context = await takeContext(env, userId, takeId);
  const { manifest, digest } = await loadManifest(env, context);
  try {
    const score = await readFrozenNativeScore(manifest, hash => verifiedFile(env, fileKey(context.prefix, hash), hash));
    return { takeDigest: digest, source: manifest.score ? 'frozen' : 'legacy', score };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(409, 'Frozen playback score could not be read');
  }
}

export async function readCompiledNativeTake(env: Env, userId: string, takeId: string) {
  const context = await takeContext(env, userId, takeId);
  const { manifest, digest } = await loadManifest(env, context);
  try {
    const result = await compileFrozenNativeTake(manifest, digest, hash => verifiedFile(env, fileKey(context.prefix, hash), hash),
      file => frozenFileIntact(env, userId, context.source.projectId, file));
    const key = `${context.prefix}/compiled/${digest}.json`;
    const stored = await env.BUCKET.put(key, Uint8Array.from(result.bytes), {
      onlyIf: { etagDoesNotMatch: '*' },
      httpMetadata: { contentType: 'application/json' },
      customMetadata: { sha256: result.digest },
    });
    if (!stored) await verifiedFile(env, key, result.digest, result.bytes.byteLength);
    return result;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(409, error instanceof Error ? error.message : 'Native take could not be compiled');
  }
}

export async function readNativeTakeFile(env: Env, userId: string, takeId: string, digest: string) {
  const context = await takeContext(env, userId, takeId);
  const { manifest } = await loadManifest(env, context);
  const file = manifest.score?.sha256 === digest ? manifest.score :
    manifest.definitions.flatMap(definition => [definition.recipe, definition.mesh]).find(asset => asset.sha256 === digest);
  const sceneFile = manifest.scene?.files.find(item => item.sha256 === digest);
  if (!file && sceneFile) return { bytes: await openFrozenFile(env, userId, context.source.projectId, sceneFile), mediaType: sceneFile.mediaType };
  if (!file) throw notFound('Native take file not found');
  const bytes = await verifiedFile(env, fileKey(context.prefix, digest), digest, file.byteLength);
  return { bytes, mediaType: file.mediaType };
}
