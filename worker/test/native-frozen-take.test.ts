import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { NATIVE_COMPOSITION_KEY, type NativeComposition, type nativeRegenerationDiff } from '../../shared/native/composition';
import { SOURCE_FRAME } from '../../shared/export/take-publication';
import { compileFrozenNativeTake, type FrozenNativeManifest } from '../../shared/native/frozen-take';
import { glbJson } from '../../shared/glb-parts';
import { PARTS_MATERIALS_KEY } from '../../shared/scene';
import { json, registerUser, requestAs, resetDatabase } from './helpers';
import { createScene, getScene, primitive } from './scene-fixtures';

const world = (openingWidth = 2, revision = 0): NativeComposition => ({
  version: 1, units: 'm', id: 'entrance', revision,
  definitions: [{
    version: 1, units: 'm', id: 'frame', revision, name: 'Entry frame', kind: 'frame',
    width: 3, height: 2, depth: 0.1, openingHeight: 1.5, openingWidth,
  }],
  instances: [
    { id: 'room', parentId: null, definitionId: null, position: [10, 0, 5], rotation: [0, 90, 0], locked: false, materialOverrides: {} },
    { id: 'left', parentId: 'room', definitionId: 'frame', position: [2, 0, 0], rotation: [0, 0, 0], locked: false, materialOverrides: {} },
    { id: 'right', parentId: 'room', definitionId: 'frame', position: [5, 0, 0], rotation: [0, 0, 0], locked: false, materialOverrides: { 'native:frame:right': 'red' }, partEdits: { 'native:frame:right': { name: 'Red post', locked: false } } },
  ],
});
const op = (value: NativeComposition) => ({ type: 'set scene setting', key: NATIVE_COMPOSITION_KEY, value });
const palette = { type: 'set scene setting', key: PARTS_MATERIALS_KEY, value: { locked: false, materials: [
  { id: 'red', name: 'Paint', color: '#ff0000', roughness: 0.5, metalness: 0 },
] } };
const optics = { sensorFormat: 'S35', sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 35, focusDistance: 3, aperture: 2.8, aspect: '16:9' };
const lighting = { type: 'fresnel', mode: 'Dimmer', channel: 1, universe: 1, address: 12, colour: '#ffeecc', purpose: 'Fill',
  positionId: 'rig', offset: 0.5, focus: { x: 0, y: 1, z: 2 }, beamAngle: 35 };
const camera = primitive('box', 'wide', { kind: 'camera', group: 'cameras', params: optics, position: { x: 2, y: 1.6, z: 5 } });
const fixture = primitive('box', 'fill', { kind: 'fixture', group: 'lights', params: lighting, position: { x: 0.5, y: 4, z: 0 } });
const rig = primitive('box', 'rig', { kind: 'lighting_position', group: 'lights', position: { x: 0, y: 4, z: 0 },
  params: { type: 'bar', label: 'LX1', height: 4, length: 6 } });

beforeEach(resetDatabase);

it('seals the editable A/B inputs and regenerates compiled bytes from frozen files', async () => {
  const owner = await registerUser('native-take-owner@example.test');
  const other = await registerUser('native-take-other@example.test');
  const created = await createScene(owner);
  const save = async (revision: number, ...ops: unknown[]) => requestAs(owner, `/api/scenes/${created.id}/ops`, json('POST', { baseRevision: revision, ops }));
  const take = async (name: string) => {
    const result = await requestAs(owner, `/api/scenes/${created.id}/takes`, json('POST', { name }));
    expect(result.status).toBe(201);
    return ((await result.json()) as { id: string }).id;
  };
  const path = (id: string) => `/api/takes/${id}/native-world/v1`;
  const seal = async (id: string) => {
    const result = await requestAs(owner, path(id), json('POST', {}));
    expect(result.status).toBe(200);
    return await result.json() as { digest: string; manifest: FrozenNativeManifest };
  };
  const compile = (id: string) => requestAs(owner, path(id) + '/compiled');

  const initialOps = [camera, rig, fixture].map(object => ({ type: 'add', object }));
  expect((await save(created.revision, palette, op(world()), ...initialOps)).status).toBe(200);
  const a = await take('Entrance A');
  const scene = await getScene(owner, created.id);
  expect(scene.settings[NATIVE_COMPOSITION_KEY]).toEqual(world());
  expect((await save(scene.revision - 1, op(world(2.2, 1)))).status).toBe(409);
  expect((await save(scene.revision, op(world(2.2, 1)),
    { type: 'set params', id: 'wide', params: { ...optics, focalLength: 50 } },
    { type: 'set params', id: 'fill', params: { ...lighting, colour: '#aabbff' } },
  )).status).toBe(200);
  const b = await take('Entrance B');
  // Seal A after the live change. Only the frozen source may contribute.
  const [frozenA, replayA] = await Promise.all([seal(a), seal(a)]);
  const frozenB = await seal(b);
  expect(replayA).toEqual(frozenA);
  expect(frozenA.manifest.frame).toEqual(SOURCE_FRAME);
  expect(frozenA.digest).not.toBe(frozenB.digest);
  expect(frozenA.manifest.cameraLighting).toMatchObject({
    cameras: [{ id: 'wide', position: camera.position, optics }],
    fixtures: [{ id: 'fill', position: fixture.position, lighting }],
    positions: [{ id: 'rig', position: rig.position, support: rig.params }],
  });
  expect(frozenB.manifest.cameraLighting).toMatchObject({
    cameras: [{ id: 'wide', optics: { focalLength: 50 } }],
    fixtures: [{ id: 'fill', lighting: { colour: '#aabbff' } }],
  });
  expect(await (await requestAs(owner, path(a))).json()).toEqual(frozenA);
  expect((await requestAs(other, path(a))).status).toBe(404);
  expect((await requestAs(other, path(a) + '/compiled')).status).toBe(404);
  const [defA] = frozenA.manifest.definitions;
  const [defB] = frozenB.manifest.definitions;
  expect(defA.volumeM3).toBeCloseTo(0.300, 12);
  expect(defB.volumeM3).toBeCloseTo(0.270, 12);
  expect(defA.features.map(feature => feature.id)).toEqual(defB.features.map(feature => feature.id));
  expect(defA.mesh.sha256).not.toBe(defB.mesh.sha256);
  expect(defA.recipe.sha256).not.toBe(defB.recipe.sha256);
  const response = await compile(a);
  expect(response.status).toBe(200);
  const compiled = await response.json() as { takeDigest: string; instances: {
    id: string; worldMatrix: number[]; mesh: { sha256: string }; parts: { featureId: string; materialOverride: string | null; name: string }[];
    openingCorners: number[][] | null }[] };
  expect(compiled.takeDigest).toBe(frozenA.digest);
  expect(compiled).toMatchObject({ cameraLighting: frozenA.manifest.cameraLighting });
  const unmounted = structuredClone(frozenA.manifest);
  unmounted.cameraLighting!.positions = [];
  await expect(compileFrozenNativeTake(unmounted, frozenA.digest, () => Promise.resolve(null)))
    .rejects.toThrow('Frozen light fill references missing lighting position rig');
  const left = compiled.instances.find(instance => instance.id === 'left')!;
  const right = compiled.instances.find(instance => instance.id === 'right')!;
  expect(left.worldMatrix.slice(12, 15)).toEqual([10, 0, 3]);
  expect(left.mesh.sha256).toBe(right.mesh.sha256);
  expect(right.parts.find(part => part.featureId === 'native:frame:right')).toMatchObject({ materialOverride: 'red', name: 'Red post' });
  expect(left.openingCorners?.[0]).toEqual([10, 0.25, 4]);
  expect(left.openingCorners?.[1]).toEqual([10, 0.25, 2]);
  const first = await compile(b);
  const second = await compile(b);
  expect(first.status).toBe(200);
  const original = await first.text();
  expect(original).toBe(await second.text());
  const derivedKey = `users/${owner.id}/projects/${created.projectId}/takes/${b}/native-world-take-v1/compiled/${frozenB.digest}.json`;
  const derived = await env.BUCKET.get(derivedKey);
  expect(await derived?.text()).toBe(original);
  // The compiled form is derived, never edited: no method writes or deletes it.
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    expect((await requestAs(owner, path(b) + '/compiled', json(method, { compiled: 'edited' }))).status, method).toBe(404);
  }
  expect(await (await env.BUCKET.get(derivedKey))?.text()).toBe(original);
  await env.BUCKET.put(derivedKey, 'modified');
  expect((await compile(b)).status).toBe(409);
  await env.BUCKET.delete(derivedKey);
  expect(await (await compile(b)).text()).toBe(original);

  const meshFile = path(a) + '/files/' + defA.mesh.sha256;
  const download = await requestAs(owner, meshFile);
  expect(download.status).toBe(200);
  const parsed = glbJson(new Uint8Array(await download.arrayBuffer()));
  expect(parsed.nodes).toHaveLength(5);
  expect((await requestAs(other, meshFile)).status).toBe(404);
  const cells = await requestAs(owner, path(a) + '/cells');
  expect(cells.status).toBe(200);
  expect(await cells.json()).toMatchObject({
    assets: [{ key: defA.mesh.sha256, sha256: defA.mesh.sha256 }],
    objects: [{ id: 'left' }, { id: 'right' }],
  });
  expect((await requestAs(other, path(a) + '/cells')).status).toBe(404);
  expect((await requestAs(other, path(a), json('POST', {}))).status).toBe(404);
  const recipeResponse = await requestAs(owner, path(a) + '/files/' + defA.recipe.sha256);
  expect(recipeResponse.status).toBe(200);
  expect(await recipeResponse.json()).toEqual(world().definitions[0]);

  const key = `users/${owner.id}/projects/${created.projectId}/takes/${a}/native-world-take-v1/files/${defA.mesh.sha256}`;
  await env.BUCKET.put(key, new Uint8Array(defA.mesh.byteLength));
  expect((await compile(a)).status).toBe(409);
  expect((await requestAs(owner, meshFile)).status).toBe(409);
  expect((await compile(b)).status).toBe(200);
  // Summaries remain available when a detail asset cannot be read.
  expect((await requestAs(owner, path(a) + '/cells')).status).toBe(200);
  expect((await requestAs(owner, `/api/projects/${created.projectId}`, { method: 'DELETE' })).status).toBe(204);
  expect(await env.BUCKET.head(key)).toBeNull();
});

it('previews linked definition changes and local overrides before two revision-checked saves', async () => {
  const owner = await registerUser('native-preview-owner@example.test');
  const other = await registerUser('native-preview-other@example.test');
  const scene = await createScene(owner);
  const path = `/api/scenes/${scene.id}`;
  const save = (baseRevision: number, ...ops: unknown[]) => requestAs(owner, path + '/ops', json('POST', { baseRevision, ops }));
  const preview = (baseRevision: number, composition: NativeComposition, user = owner) =>
    requestAs(user, path + '/native-composition/preview', json('POST', { baseRevision, composition }));

  expect((await save(scene.revision, palette, op(world()))).status).toBe(200);
  const saved = await getScene(owner, scene.id);
  const proposal = world(2.2, 1);
  expect((await preview(saved.revision, proposal, other)).status).toBe(404);
  const response = await preview(saved.revision, proposal);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  const body = await response.json();
  expect(body).toMatchObject({
    baseRevision: saved.revision, compositionRevision: 0,
    diff: {
      changedDefinitionIds: ['frame'], changedIds: ['left', 'right'], addedIds: [], removedIds: [],
      instanceChanges: [
        { id: 'left', definitionChanged: true, retainedMaterialOverrides: [], before: { parentId: 'room' }, after: { parentId: 'room' } },
        { id: 'right', definitionChanged: true, retainedMaterialOverrides: [{ featureId: 'native:frame:right', materialId: 'red' }] },
      ],
      applicable: true, previewOnly: true,
    },
  });
  const { instanceChanges } = (body as { diff: ReturnType<typeof nativeRegenerationDiff> }).diff;
  expect(instanceChanges[0].after.worldMatrix.slice(12, 15)).toEqual([10, 0, 3]);
  expect(instanceChanges[0].after.worldMatrix).toEqual(instanceChanges[0].before.worldMatrix);
  expect(await (await preview(saved.revision, proposal)).json()).toEqual(body);
  expect(await getScene(owner, scene.id)).toEqual(saved);

  expect((await save(saved.revision, op(proposal))).status).toBe(200);
  const first = await getScene(owner, scene.id);
  const stale = await preview(saved.revision, proposal);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ details: { revision: first.revision } });
  expect((await preview(first.revision, proposal)).status).toBe(409);
  const secondProposal = world(2.4, 2);
  expect((await preview(first.revision, secondProposal)).status).toBe(200);
  expect((await save(first.revision, op(secondProposal))).status).toBe(200);
  expect((await getScene(owner, scene.id)).settings[NATIVE_COMPOSITION_KEY]).toEqual(secondProposal);

  const take = await requestAs(owner, path + '/takes', json('POST', { name: 'Previewed composition' }));
  expect(take.status).toBe(201);
  const { id } = await take.json() as { id: string };
  const sealed = await requestAs(owner, `/api/takes/${id}/native-world/v1`, json('POST', {}));
  expect(sealed.status).toBe(200);
  const compiled = await requestAs(owner, `/api/takes/${id}/native-world/v1/compiled`);
  expect(compiled.status).toBe(200);
  const { instances } = await compiled.json() as { instances: { id: string; mesh: { sha256: string } | null; worldMatrix: number[] }[] };
  const left = instances.find(instance => instance.id === 'left');
  expect(left?.mesh?.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(left?.mesh).toEqual(instances.find(instance => instance.id === 'right')?.mesh);
  expect(left?.worldMatrix.slice(12, 15)).toEqual([10, 0, 3]);
});

it('flags lost native overrides and refuses cycles, unknown materials and locked destinations without saving', async () => {
  const owner = await registerUser('native-preview-guards@example.test');
  const scene = await createScene(owner);
  const path = `/api/scenes/${scene.id}`;
  const save = (baseRevision: number, ...ops: unknown[]) => requestAs(owner, path + '/ops', json('POST', { baseRevision, ops }));
  const original = world();
  original.instances.push({ ...original.instances[0], id: 'locked-group', locked: true });
  expect((await save(scene.revision, palette, op(original))).status).toBe(200);
  const saved = await getScene(owner, scene.id);
  const preview = (composition: NativeComposition) =>
    requestAs(owner, path + '/native-composition/preview', json('POST', { baseRevision: saved.revision, composition }));
  const proposal = () => ({ ...structuredClone(original), revision: 1 });
  const remove = proposal();
  remove.instances = remove.instances.filter(instance => instance.id !== 'right');
  const impact = await preview(remove);
  expect(impact.status).toBe(200);
  expect(await impact.json()).toMatchObject({
    diff: {
      applicable: false, removedIds: ['right'],
      removedOverrides: [{ instanceId: 'right', featureId: 'native:frame:right', materialId: 'red' }],
      removedPartEdits: [{ instanceId: 'right', featureId: 'native:frame:right' }],
    },
  });
  expect((await save(saved.revision, op(remove))).status).toBe(400);

  const cycle = proposal();
  cycle.instances[0].parentId = 'left';
  const invalidAncestry = await preview(cycle);
  expect(invalidAncestry.status).toBe(422);
  expect(await invalidAncestry.json()).toMatchObject({ error: expect.stringContaining('Cyclic') });

  const material = proposal();
  material.instances[2].materialOverrides['native:frame:right'] = 'missing';
  const invalidMaterial = await preview(material);
  expect(invalidMaterial.status).toBe(422);
  expect(await invalidMaterial.json()).toMatchObject({ details: [{ message: expect.stringContaining('unknown material missing') }] });

  const reparent = proposal();
  reparent.instances[1].parentId = 'locked-group';
  const locked = await preview(reparent);
  expect(locked.status).toBe(422);
  expect(await locked.json()).toMatchObject({ error: 'Locked native destination parent: locked-group' });
  expect(await getScene(owner, scene.id)).toEqual(saved);
});

it('refuses stale, cyclic and locked edits without changing the saved composition', async () => {
  const owner = await registerUser('native-take-lock@example.test');
  const created = await createScene(owner);
  const save = (baseRevision: number, ...ops: unknown[]) =>
    requestAs(owner, `/api/scenes/${created.id}/ops`, json('POST', { baseRevision, ops }));
  const locked = world();
  locked.instances[0].locked = true;
  expect((await save(created.revision, palette, op(locked))).status).toBe(200);
  const current = await getScene(owner, created.id);

  const proposal = world(2.2, 1);
  proposal.instances[0].locked = true;
  expect((await save(current.revision, op(proposal))).status).toBe(400);
  expect((await getScene(owner, created.id)).settings[NATIVE_COMPOSITION_KEY]).toEqual(locked);

  const unlock = world(2, 1);
  unlock.definitions[0].revision = 0;
  expect((await save(current.revision, op(unlock))).status).toBe(200);
  const unlocked = await getScene(owner, created.id);
  const cyclic = world(2, 2);
  cyclic.instances[0].parentId = 'left';
  expect((await save(unlocked.revision, op(cyclic))).status).toBe(400);
  expect((await getScene(owner, created.id)).settings[NATIVE_COMPOSITION_KEY]).toEqual(unlock);
});


it('protects a renamed locked semantic feature through regeneration', async () => {
  const owner = await registerUser('native-semantic-part@example.test');
  const created = await createScene(owner);
  const save = (baseRevision: number, ...ops: unknown[]) =>
    requestAs(owner, `/api/scenes/${created.id}/ops`, json('POST', { baseRevision, ops }));
  const locked = world();
  locked.instances[2].partEdits!['native:frame:right'].locked = true;
  expect((await save(created.revision, palette, op(locked))).status).toBe(200);
  const current = await getScene(owner, created.id);
  const regenerate = world(2.2, 1);
  expect(await (await save(current.revision, op(regenerate))).json()).toMatchObject({ error: expect.stringContaining('Locked native part') });
  const unlock = world(2, 1);
  unlock.definitions[0].revision = 0;
  expect((await save(current.revision, op(unlock))).status).toBe(200);
  const unlocked = await getScene(owner, created.id);
  regenerate.revision = 2;
  regenerate.instances.reverse();
  expect((await save(unlocked.revision, op(regenerate))).status).toBe(200);
  const reopened = (await getScene(owner, created.id)).settings[NATIVE_COMPOSITION_KEY] as NativeComposition;
  const right = reopened.instances.find(instance => instance.id === 'right')!;
  expect(right.partEdits?.['native:frame:right']).toEqual({ name: 'Red post', locked: false });
  expect(right.materialOverrides['native:frame:right']).toBe('red');
});
