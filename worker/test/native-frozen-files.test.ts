/** Uploaded files, textures and collision inside a frozen take (#374). */
import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { packGlb } from '../../shared/export/box-glb';
import { NATIVE_COMPOSITION_KEY } from '../../shared/native/composition';
import { FROZEN_FILE_LIMITS, freezeSceneFiles, frozenFileKey } from '../services/native-take-files';
import type { FrozenNativeManifest } from '../../shared/native/frozen-take';
import { nativeDigest } from '../../shared/native/recipe';
import { PARTS_MATERIALS_KEY } from '../../shared/scene';
import { defaultWorldParams } from '../../shared/world';
import { expireDeleted, json, registerUser, requestAs, resetDatabase, setPlanValue, type TestUser } from './helpers';
import { createScene, getScene, primitive } from './scene-fixtures';

const pixels = (seed: number) => Uint8Array.from({ length: 64 }, (_, i) => (i * 7 + seed) % 256);
/** One triangle and, after it, one picture held in the file. */
function mesh(seed: number, images: unknown[] = [{ bufferView: 1, mimeType: 'image/png' }]) {
  const triangle = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer), bin = new Uint8Array(100);
  bin.set(triangle); bin.set(pixels(seed), 36);
  return packGlb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], images,
    buffers: [{ byteLength: 100 }], bufferViews: [{ buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 64 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
  }, bin);
}
const composition = { type: 'set scene setting', key: NATIVE_COMPOSITION_KEY, value: {
  version: 1, units: 'm', id: 'w', revision: 0,
  definitions: [{ version: 1, units: 'm', id: 'frame', revision: 0, name: 'Frame', kind: 'frame', width: 3, height: 2, depth: 0.1, openingWidth: 2, openingHeight: 1.5 }],
  instances: [{ id: 'door', parentId: null, definitionId: 'frame', position: [0, 0, 0], rotation: [0, 0, 0], locked: false, materialOverrides: {} }],
} };
const paint = (id: string, color: string) => ({ id, name: id, color, roughness: 0.5, metalness: 0 });
const palette = { type: 'set scene setting', key: PARTS_MATERIALS_KEY, value: { locked: false, materials: [paint('oak', '#aa7744'), paint('steel', '#888888'), paint('spare', '#000000')] } };
type Sealed = { digest: string; manifest: FrozenNativeManifest };

let owner: TestUser, scene: { id: string; projectId: string }, meshKey: string;
beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser('frozen-files@example.test');
  scene = await createScene(owner);
  meshKey = `users/${owner.id}/dress/statue.glb`;
  await env.BUCKET.put(meshKey, mesh(1), { httpMetadata: { contentType: 'model/gltf-binary' } });
});
const save = async (...ops: unknown[]) => {
  const result = await requestAs(owner, `/api/scenes/${scene.id}/ops`, json('POST', { baseRevision: (await getScene(owner, scene.id)).revision, ops }));
  expect(result.status, await result.clone().text()).toBe(200);
};
const take = async (name: string) => {
  const result = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json('POST', { name }));
  expect(result.status).toBe(201);
  return `/api/takes/${((await result.json()) as { id: string }).id}/native-world/v1`;
};
const seal = (path: string, input: unknown = {}, user = owner) => requestAs(user, path, json('POST', input));
const sealed = async (path: string, input?: unknown) => {
  const result = await seal(path, input);
  expect(result.status, await result.clone().text()).toBe(200);
  return await result.json() as Sealed;
};
const statue = (id: string, x: number, over: Record<string, unknown> = {}) =>
  ({ type: 'add', object: primitive('box', id, { asset: meshKey, position: { x, y: 1, z: 0 }, ...over }) });
const stored = async () => (await env.BUCKET.list({ prefix: `users/${owner.id}/projects/${scene.projectId}/takes/shared-files/` })).objects.map(o => o.key);

it('two instances share one mesh with their own materials, and A keeps its bytes after B replaces the mesh', async () => {
  await save(palette, composition, statue('left', -3, { material: 'oak' }), statue('right', 3, { material: 'steel' }));
  const a = await take('A');
  const nextKey = `users/${owner.id}/dress/statue-2.glb`;
  await env.BUCKET.put(nextKey, mesh(2));
  await save({ type: 'set asset', id: 'right', asset: nextKey }, { type: 'set asset', id: 'left', asset: nextKey }, { type: 'set material', id: 'left', material: 'steel' });
  const b = await take('B');
  const frozenA = await sealed(a), digest = await nativeDigest(mesh(1));
  expect(frozenA.manifest.scene).toMatchObject({
    objects: [
      { id: 'left', fidelity: 'file', materialId: 'oak', position: { x: -3, y: 1, z: 0 }, files: [{ role: 'asset', sha256: digest }] },
      { id: 'right', fidelity: 'file', materialId: 'steel', files: [{ role: 'asset', sha256: digest }] },
    ],
    files: [{ sha256: digest, byteLength: mesh(1).byteLength, mediaType: 'model/gltf-binary',
      textures: [{ image: 0, sha256: await nativeDigest(pixels(1)), byteLength: 64, mediaType: 'image/png' }] }],
    materials: [{ id: 'oak' }, { id: 'steel' }],
    collision: [{ objectId: 'left', shape: 'box', visualOnly: true }, { objectId: 'right' }],
  });
  expect(await stored()).toHaveLength(1);
  // The upload goes away. A still resolves its own bytes, and a lost reply gets the same receipt.
  await env.BUCKET.delete(meshKey);
  expect(await sealed(a)).toEqual(frozenA);
  const file = await requestAs(owner, `${a}/files/${digest}`);
  expect(file.status).toBe(200);
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(mesh(1));
  const compiled = await requestAs(owner, `${a}/compiled`);
  expect(compiled.status).toBe(200);
  expect(await compiled.json()).toMatchObject({ contract: 'scenographist.compiled-native-world-take/v2', takeDigest: frozenA.digest, scene: frozenA.manifest.scene });
  const frozenB = await sealed(b);
  expect(frozenB.digest).not.toBe(frozenA.digest);
  expect(frozenB.manifest.scene!.files.map(f => f.sha256)).toEqual([await nativeDigest(mesh(2))]);
  expect((await requestAs(owner, `${b}/files/${digest}`)).status).toBe(404);
  // Knowing a digest gives another account nothing.
  const other = await registerUser('frozen-files-other@example.test');
  expect((await requestAs(other, `${a}/files/${digest}`)).status).toBe(404);
  expect((await seal(a, {}, other)).status).toBe(404);
  // A changed copy is refused, not served.
  await env.BUCKET.put(frozenFileKey(owner.id, scene.projectId, digest), new Uint8Array(mesh(1).byteLength));
  expect((await requestAs(owner, `${a}/files/${digest}`)).status).toBe(409);
  expect((await requestAs(owner, `${a}/compiled`)).status).toBe(409);
  expect((await requestAs(owner, `${b}/compiled`)).status).toBe(200);
  expect((await requestAs(owner, `/api/projects/${scene.projectId}`, { method: 'DELETE' })).status).toBe(204);
  await expireDeleted();
  expect(await stored()).toEqual([]);
});

it('a missing or damaged file stops the freeze and names each object, until a box is chosen', async () => {
  const badKey = `users/${owner.id}/dress/bad.glb`, outsideKey = `users/${owner.id}/dress/outside.glb`;
  await env.BUCKET.put(badKey, mesh(3).subarray(0, 200));
  await env.BUCKET.put(outsideKey, mesh(4, [{ uri: 'wood.png' }]));
  await save(composition, statue('gone', -3, { name: 'Statue' }), statue('torn', 0, { name: 'Bust', asset: badKey }), statue('partial', 3, { name: 'Vase', asset: outsideKey }));
  const path = await take('A');
  await env.BUCKET.delete(meshKey);
  const refused = await seal(path);
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({
    error: 'This take cannot be frozen: Statue, the file is missing, and 2 more.',
    details: { reason: 'frozen_files', objects: [
      { objectId: 'gone', name: 'Statue', reason: 'missing' },
      { objectId: 'torn', name: 'Bust', reason: 'unreadable' },
      { objectId: 'partial', name: 'Vase', reason: 'outside-texture' },
    ] },
  });
  expect((await requestAs(owner, path)).status).toBe(404);
  expect(await stored()).toEqual([]);
  expect((await seal(path, { proxies: ['gone'] })).status).toBe(422);
  expect((await seal(path, { proxies: ['door'] })).status).toBe(422);
  const proxies = ['gone', 'torn', 'partial'], frozen = await sealed(path, { proxies });
  expect(frozen.manifest.scene!.objects.map(o => [o.id, o.fidelity, o.files])).toEqual([['gone', 'proxy', []], ['partial', 'proxy', []], ['torn', 'proxy', []]]);
  expect(frozen.manifest.scene!.files).toEqual([]);
  expect(await sealed(path)).toEqual(frozen);
  expect(await sealed(path, { proxies })).toEqual(frozen);
  expect((await seal(path, { proxies: ['gone'] })).status).toBe(409);
});

it('freezes the files named inside params, without any storage key', async () => {
  const splat = `users/${owner.id}/worlds/hall.spz`, bytes = Uint8Array.from([1, 2, 3, 4, 5]);
  await env.BUCKET.put(splat, bytes, { httpMetadata: { contentType: 'application/octet-stream' } });
  await save(composition, { type: 'add', object: primitive('box', 'hall', { kind: 'world', group: 'world', params: defaultWorldParams({ state: 'succeeded', splatKey: splat, splatFormat: 'spz' }) }) },
    { type: 'add', object: primitive('box', 'plinth', { position: { x: 4, y: 0.5, z: 4 } }) });
  const { manifest } = await sealed(await take('World')), digest = await nativeDigest(bytes);
  expect(manifest.scene!.objects).toMatchObject([
    { id: 'hall', fidelity: 'file', params: { splatKey: `sha256:${digest}`, meshKey: null }, files: [{ role: 'params.splatKey', sha256: digest }] },
    { id: 'plinth', fidelity: 'authored', files: [] },
  ]);
  expect(manifest.scene!.collision.map(c => c.objectId)).toEqual(['plinth']);
  expect(JSON.stringify(manifest)).not.toContain('users/');
});

it('a scene with only the native composition freezes to the same manifest as before', async () => {
  await save(composition);
  const path = await take('Native only'), { manifest } = await sealed(path);
  expect(manifest).not.toHaveProperty('scene');
  expect(await (await requestAs(owner, `${path}/compiled`)).json()).toMatchObject({ contract: 'scenographist.compiled-native-world-take/v1' });
});

it('refuses a take over its texture limit before it copies anything', async () => {
  const many = Array.from({ length: FROZEN_FILE_LIMITS.textures + 1 }, () => ({ uri: 'data:image/png;base64,AAAA' }));
  await env.BUCKET.put(meshKey, mesh(1, many));
  await save(composition, statue('left', 0));
  expect((await seal(await take('Too many'))).status).toBe(422);
  expect(await stored()).toEqual([]);
});

it('counts its copies against the storage limit, also when two takes are frozen at once', async () => {
  const nextKey = `users/${owner.id}/dress/statue-2.glb`;
  await env.BUCKET.put(nextKey, mesh(2));
  await save(composition, statue('left', -3));
  const a = await take('A');
  await save({ type: 'set asset', id: 'left', asset: nextKey });
  const b = await take('B');
  const used = (await env.BUCKET.list({ prefix: `users/${owner.id}/` })).objects.reduce((sum, o) => sum + o.size, 0);
  // Room for one copy, not for two.
  let back = setPlanValue('concept', 'storage.bytes', used + Math.floor(mesh(1).byteLength * 1.5));
  try {
    const statuses = (await Promise.all([seal(a), seal(b)])).map(result => result.status);
    expect(statuses.sort()).toEqual([200, 413]);
    expect(await stored()).toHaveLength(1);
    // The room stays held while a file is copied.
    back(); back = setPlanValue('concept', 'storage.bytes', 1_000_000);
    const holds = () => env.DB.prepare('SELECT COUNT(*) AS n FROM storage_holds').first<number>('n'), during: unknown[] = [];
    await env.BUCKET.delete(await stored());
    const bucket = new Proxy(env.BUCKET, { get: (target, name) => name === 'put'
      ? async (...args: Parameters<R2Bucket['put']>) => { during.push(await holds()); return target.put(...args); }
      : (target[name as keyof R2Bucket] as () => unknown).bind(target) });
    const { graph } = (await env.DB.prepare('SELECT graph FROM scenes WHERE id = ?').bind(scene.id).first<{ graph: string }>())!;
    await freezeSceneFiles({ ...env, BUCKET: bucket }, owner.id, JSON.parse(graph), new Set());
    expect(during).toEqual([1]);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM storage_holds').first('n')).toBe(0);
  } finally { back(); }
});

it('freezes a take that has no native parts, and refuses one with nothing in it', async () => {
  expect((await seal(await take('Empty'))).status).toBe(422);
  await save(palette, statue('left', -3, { material: 'oak' }), { type: 'add', object: primitive('box', 'plinth', { position: { x: 4, y: 0.5, z: 4 } }) });
  const a = await take('A'), frozen = await sealed(a), digest = await nativeDigest(mesh(1));
  expect(frozen.manifest).toMatchObject({ definitions: [], composition: { definitions: [], instances: [] },
    scene: { objects: [{ id: 'left', fidelity: 'file' }, { id: 'plinth', fidelity: 'authored' }], files: [{ sha256: digest }] } });
  await save({ type: 'remove', id: 'left' });
  await env.BUCKET.delete(meshKey);
  expect(await sealed(a)).toEqual(frozen);
  expect((await sealed(await take('B'))).digest).not.toBe(frozen.digest);
  expect(new Uint8Array(await (await requestAs(owner, `${a}/files/${digest}`)).arrayBuffer())).toEqual(mesh(1));
  expect(await (await requestAs(owner, `${a}/compiled`)).json()).toMatchObject({ contract: 'scenographist.compiled-native-world-take/v2', instances: [], scene: frozen.manifest.scene });
  // It has no native geometry to split into cells.
  expect((await requestAs(owner, `${a}/cells`)).status).toBe(422);
});

it.each(['empty', 'queued', 'running', 'failed'] as const)('a world that is %s stops the freeze until a box is chosen', async state => {
  await save({ type: 'add', object: primitive('box', 'hall', { name: 'Hall', kind: 'world', group: 'world', params: defaultWorldParams({ state }) }) });
  const path = await take('A'), refused = await seal(path);
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ details: { reason: 'frozen_files', objects: [{ objectId: 'hall', name: 'Hall', reason: 'unmade' }] } });
  expect((await requestAs(owner, path)).status).toBe(404);
  const { manifest } = await sealed(path, { proxies: ['hall'] });
  expect(manifest.scene!.objects).toMatchObject([{ id: 'hall', fidelity: 'proxy', files: [] }]);
  expect((await requestAs(owner, `${path}/compiled`)).status).toBe(200);
});

it('freezes a take that holds only a camera', async () => {
  const optics = { sensorFormat: 'Super 35', sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 35, focusDistance: 4, aperture: 2.8, aspect: '16:9' };
  await save({ type: 'add', object: primitive('box', 'wide', { kind: 'camera', group: 'cameras', params: optics }) });
  const path = await take('A'), { manifest } = await sealed(path);
  expect(manifest).not.toHaveProperty('scene');
  expect(manifest.cameraLighting!.cameras).toMatchObject([{ id: 'wide', optics }]);
  expect(await (await requestAs(owner, `${path}/compiled`)).json()).toMatchObject({ instances: [], cameraLighting: manifest.cameraLighting });
});
