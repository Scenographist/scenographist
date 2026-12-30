import { beforeEach, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { proposeCadPart } from '../../shared/cad-part';
import type { CadApplyReceipt } from '../../shared/native-cad/saved';
import { createScene, edit, getScene } from './scene-fixtures';
import { expireDeleted, json, registerUser, requestAs, resetDatabase } from './helpers';

beforeEach(resetDatabase);

it('applies, replays and restores a bounded cut without replacing an earlier take', async () => {
  const owner = await registerUser('cad-editor@example.test');
  const other = await registerUser('other-cad-editor@example.test');
  const scene = await createScene(owner);
  const route = `/api/scenes/${scene.id}/cad-parts`;
  const noCut = proposeCadPart('panel width 2000mm depth 10cm height 1m');
  const cut = structuredClone(noCut);
  cut.components[0].subtract = [{
    id: 'opening', center: { x: 0, y: 0, z: 0 }, size: { width: 0.4, height: 0.5, depth: 0.1 },
  }];
  const firstInput = { operationId: 'create-panel', baseRevision: scene.revision, spec: noCut };
  expect((await requestAs(other, route + '/apply', json('POST', firstInput))).status).toBe(404);
  const raw = await requestAs(owner, route + '/apply', json('POST', firstInput));
  expect(raw.status).toBe(200);
  const first = await raw.json() as CadApplyReceipt;
  expect(first.params.volumeM3).toBeCloseTo(0.200, 12);
  expect(first.params.recipe.units).toBe('m');

  const frozen = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json('POST', { name: 'Before opening' }));
  expect(frozen.status).toBe(201);
  const takeId = ((await frozen.json()) as { id: string }).id;
  const revision = (await getScene(owner, scene.id)).revision;
  const input = { operationId: 'cut-opening', objectId: first.objectId, baseRevision: revision, spec: cut };
  const replies = await Promise.all([requestAs(owner, route + '/apply', json('POST', input)), requestAs(owner, route + '/apply', json('POST', input))]);
  expect(replies.map(response => response.status)).toEqual([200, 200]);
  const [second, replay] = await Promise.all(replies.map(response => response.json() as Promise<CadApplyReceipt>));
  expect(second).toEqual(replay);
  expect(second.params.volumeM3).toBeCloseTo(0.180, 12);
  expect(second.params.featureIds).toEqual(['body', 'body:opening']);
  expect(second.sceneRevision).toBe(revision + 1);
  expect(second.params.meshSha256).not.toBe(first.params.meshSha256);
  const saved = await getScene(owner, scene.id);
  expect(saved.objects).toHaveLength(1);
  expect(saved.objects[0]).toMatchObject({ id: first.objectId, params: second.params, provenance: 'visual only' });
  const mesh = await requestAs(owner, `/api/assets/${saved.objects[0].asset}`);
  expect(mesh.status).toBe(200);
  expect(mesh.headers.get('Content-Type')).toBe('model/gltf-binary');
  expect((await requestAs(other, `/api/assets/${saved.objects[0].asset}`)).status).toBe(403);

  expect((await requestAs(owner, route + '/apply', json('POST', { ...input, operationId: 'stale-editor' }))).status).toBe(409);
  expect((await requestAs(owner, route + '/apply', json('POST', { ...input, spec: noCut }))).status).toBe(409);
  const earlier = await requestAs(owner, `/api/takes/${takeId}`);
  expect(await earlier.json()).toMatchObject({ snapshot: { objects: [{ id: first.objectId, params: first.params }] } });

  const restored = await requestAs(owner, route + '/apply', json('POST', {
    operationId: 'undo-cut', objectId: first.objectId, baseRevision: saved.revision, restoreOperationId: first.operationId,
  }));
  expect(restored.status).toBe(200);
  const undo = await restored.json() as CadApplyReceipt;
  expect(undo.params.recipeSha256).toBe(first.params.recipeSha256);
  expect(undo.params.meshSha256).toBe(first.params.meshSha256);
  const history = await requestAs(owner, route + `/${first.objectId}/history`);
  expect(await history.json()).toEqual([undo, second, first]);
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM generation_jobs WHERE scene_id=?').bind(scene.id).first()).toEqual({ n: 0 });
});

it('preserves an applied analytic bore on lock, invalid geometry and direct resize refusal', async () => {
  const owner = await registerUser('cad-bore@example.test');
  const scene = await createScene(owner);
  const route = `/api/scenes/${scene.id}/cad-parts/apply`;
  const spec = { version: 3, id: 'plate', revision: 1, units: 'm', kind: 'plate-bore', width: 0.5, height: 0.4,
    thickness: 0.02, workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
    bore: { id: 'bore', center: [0.05, 0], radius: 0.1 }, tolerance: 1e-7, chordError: 0.001, maximumSegments: 128 };
  const applied = await requestAs(owner, route, json('POST', { operationId: 'bore-v1', baseRevision: scene.revision, spec }));
  expect(applied.status).toBe(200);
  const first = await applied.json() as CadApplyReceipt;
  expect(first.params.volumeM3).toBeCloseTo(0.004 - 0.0002 * Math.PI, 12);
  const refused = await requestAs(owner, route, json('POST', {
    operationId: 'invalid-bore', objectId: first.objectId, baseRevision: first.sceneRevision,
    spec: { ...spec, bore: { ...spec.bore, center: [0.15, 0] } },
  }));
  expect(refused.status).toBe(400);
  expect((await getScene(owner, scene.id)).objects[0].params).toEqual(first.params);
  const resized = await requestAs(owner, `/api/scenes/${scene.id}/ops`, json('POST', {
    baseRevision: first.sceneRevision, ops: [{ type: 'resize', id: first.objectId, size: { width: 1, height: 1, depth: 1 } }],
  }));
  expect(resized.status).toBe(409);
  const locked = await edit(owner, scene.id, [{ type: 'set locked', id: first.objectId, locked: true }]);
  expect(locked.status).toBe(200);
  const baseRevision = (await getScene(owner, scene.id)).revision;
  expect((await requestAs(owner, route, json('POST', {
    operationId: 'locked-bore', objectId: first.objectId, baseRevision, spec,
  }))).status).toBe(409);
});

it('keeps the shape and its mesh through a material edit, and the exact hole through a finer mesh (#382)', async () => {
  const owner = await registerUser('cad-bore-material@example.test');
  const scene = await createScene(owner);
  const route = `/api/scenes/${scene.id}/cad-parts/apply`;
  const spec = { version: 3, id: 'plate', revision: 1, units: 'm', kind: 'plate-bore', width: 0.5, height: 0.4,
    thickness: 0.02, workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
    bore: { id: 'bore', center: [0.05, 0], radius: 0.1 }, tolerance: 1e-7, chordError: 0.001, maximumSegments: 128 };
  const coarse = await (await requestAs(owner, route, json('POST', { operationId: 'coarse', baseRevision: scene.revision, spec }))).json() as CadApplyReceipt;
  const meshes = async () => (await env.BUCKET.list({ prefix: `users/${owner.id}/projects/${scene.projectId}/cad/` })).objects.map(object => object.key);
  const before = (await getScene(owner, scene.id)).objects[0], stored = await meshes();
  expect(stored).toEqual([before.asset]);

  expect((await edit(owner, scene.id, [{ type: 'set material', id: coarse.objectId, material: '#aa3311' }])).status).toBe(200);
  const painted = await getScene(owner, scene.id);
  expect(painted.objects[0]).toEqual({ ...before, material: '#aa3311' });
  expect(await meshes()).toEqual(stored);

  const applied = await requestAs(owner, route, json('POST', {
    operationId: 'fine', objectId: coarse.objectId, baseRevision: painted.revision, spec: { ...spec, chordError: 0.0001 },
  }));
  expect(applied.status).toBe(200);
  const fine = await applied.json() as CadApplyReceipt;
  expect(fine.params.meshSha256).not.toBe(coarse.params.meshSha256);
  expect(fine.params.recipeSha256).not.toBe(coarse.params.recipeSha256);
  expect(fine.params).toMatchObject({ volumeM3: coarse.params.volumeM3, featureIds: coarse.params.featureIds, recipe: { bore: spec.bore } });
  expect((await getScene(owner, scene.id)).objects[0].material).toBe('#aa3311');
  expect(await meshes()).toHaveLength(2);
});

it('stores the shape apart from its mesh, and names the feature that is too large (#378, #382)', async () => {
  const owner = await registerUser('cad-shape@example.test');
  const scene = await createScene(owner);
  const route = `/api/scenes/${scene.id}/cad-parts/apply`;
  const spec = { version: 3, id: 'plate', revision: 1, units: 'm', kind: 'plate-bore', width: 0.5, height: 0.4,
    thickness: 0.02, workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
    bore: { id: 'bore', center: [0.05, 0], radius: 0.1 }, tolerance: 1e-7, chordError: 0.001, maximumSegments: 128 };
  let objectId: string | undefined, baseRevision = scene.revision;
  const apply = async (operationId: string, over: object) => {
    const response = await requestAs(owner, route, json('POST', { operationId, objectId, baseRevision, spec: { ...spec, ...over } }));
    expect(response.status).toBe(200);
    const receipt = await response.json() as CadApplyReceipt;
    ({ objectId, sceneRevision: baseRevision } = receipt);
    return receipt;
  };
  const coarse = await apply('coarse', {}), fine = await apply('fine', { revision: 2, chordError: 0.0001 });
  const wider = await apply('wider', { revision: 3, bore: { ...spec.bore, radius: 0.11 } });
  expect(fine.shapeSha256).toBe(coarse.shapeSha256);
  expect(fine.params.meshSha256).not.toBe(coarse.params.meshSha256);
  expect(wider.shapeSha256).not.toBe(coarse.shapeSha256);
  expect(await (await requestAs(owner, `/api/scenes/${scene.id}/cad-parts/${objectId}/history`)).json()).toEqual([wider, fine, coarse]);

  const ring = (corners: number, x = 0, radius = 1) => Array.from({ length: corners + 1 }, (_, i) => {
    const turn = 2 * Math.PI * (i % corners) / corners;
    return [x + radius * Math.cos(turn), radius * Math.sin(turn)];
  });
  const planar = (outer: unknown, holes: object[] = [], pockets: object[] = []) => ({ version: 2, id: 'panel', revision: 0, units: 'm', tolerance: 1e-7,
    workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] }, profile: { id: 'outline', outer, holes }, extrusion: { id: 'thickness', distance: 0.1 }, pockets });
  const sheet = [[-20, -5], [20, -5], [20, 5], [-20, 5], [-20, -5]], row = (n: number, corners: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `round-${i + 1}`, loop: ring(corners, 4 * i - 16) }));
  for (const [large, problem] of [
    [planar(ring(70)), 'outline: 70 corners exceed the budget of 64 for one outline'],
    [planar(sheet, [{ id: 'porthole', loop: ring(65) }]), 'porthole: 65 corners exceed the budget of 64 for one outline'],
    [planar(sheet, row(9, 4)), 'round-9: 9 openings exceed the budget of 8 for one part'],
    [planar(sheet, [], row(9, 4).map(pocket => ({ ...pocket, depth: 0.05 }))), 'round-9: 9 pockets exceed the budget of 8 for one part'],
    [planar(sheet, row(8, 64)), 'round-8: brings this face to 532 corners, over the budget of 512'],
    [{ ...spec, chordError: 1e-6, maximumSegments: 16 }, 'bore: Circle segment budget cannot meet the requested chord error'],
  ] as const) for (const [path, body] of [
    ['native-preview', { spec: large }], ['apply', { operationId: 'large', objectId, baseRevision, spec: large }],
  ] as const) {
    const refused = await requestAs(owner, `/api/scenes/${scene.id}/cad-parts/${path}`, json('POST', body));
    expect([refused.status, (await refused.json() as { error: string }).error]).toEqual([400, problem]);
  }
  expect((await getScene(owner, scene.id)).objects[0].params).toEqual(wider.params);
  // The largest face that fits still works.
  expect((await requestAs(owner, `/api/scenes/${scene.id}/cad-parts/native-preview`, json('POST', { spec: planar(sheet, row(7, 64)) }))).status).toBe(200);
});

it('binds the STEP archive to an owned frozen take and deduplicates a repeated definition', async () => {
  const { unzipSync, strFromU8 } = await import('fflate');
  const owner = await registerUser('cad-step@example.test');
  const other = await registerUser('cad-step-other@example.test');
  const scene = await createScene(owner);
  const apply = `/api/scenes/${scene.id}/cad-parts/apply`;
  const spec = {
    version: 3, id: 'drilled-plate', revision: 1, units: 'm', kind: 'plate-bore', width: 0.2, height: 0.1,
    thickness: 0.01, workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
    bore: { id: 'bore', center: [0, 0], radius: 0.01 }, tolerance: 1e-7, chordError: 0.0001, maximumSegments: 128,
  };
  const first = await requestAs(owner, apply, json('POST', { operationId: 'cad-a', baseRevision: scene.revision, spec }));
  expect(first.status).toBe(200);
  const a = await first.json() as CadApplyReceipt;
  const second = await requestAs(owner, apply, json('POST', {
    operationId: 'cad-b', baseRevision: a.sceneRevision, spec, position: { x: 0.3, y: 0.05, z: 0.005 },
  }));
  expect(second.status).toBe(200);
  const b = await second.json() as CadApplyReceipt;
  const frozen = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json('POST', { name: 'Drilled pair' }));
  expect(frozen.status).toBe(201);
  const takeId = ((await frozen.json()) as { id: string }).id;
  const download = `/api/takes/${takeId}/native-cad/step`;
  expect((await requestAs(other, download)).status).toBe(404);
  const reply = await requestAs(owner, download);
  expect(reply.status).toBe(200);
  const bytes = new Uint8Array(await reply.arrayBuffer());
  const archive = unzipSync(bytes);
  const manifest = JSON.parse(strFromU8(archive['manifest.json']));
  expect(manifest.source).toMatchObject({ authority: 'owned-take-snapshot', takeId, sceneId: scene.id, sceneRevision: b.sceneRevision });
  expect(manifest.definitions).toHaveLength(1);
  expect(manifest.instances.map((item: { objectId: string }) => item.objectId)).toEqual([a.objectId, b.objectId]);
  expect(manifest.verification).toBe('unreviewed');
  expect(manifest.definitions[0].volumeM3).toBeCloseTo(0.0002 - Math.PI * 0.01 ** 3, 12);
  expect(strFromU8(archive['assembly.step'])).toContain('CYLINDRICAL_SURFACE');

  // The second part is at z = 5 mm in the scene. ?writer=1 gives the mirrored file of earlier releases, for comparison only.
  const placed = (m: { occurrences: { translationMm: number[] }[] }) => m.occurrences.map((o) => o.translationMm[1]).filter((y) => y !== 0);
  const before = await requestAs(owner, `${download}?writer=1`);
  const old = JSON.parse(strFromU8(unzipSync(new Uint8Array(await before.arrayBuffer()))['manifest.json']));
  expect(placed(old).length).toBeGreaterThan(0);
  expect(placed(manifest)).toEqual(placed(old).map((y) => -y));
  expect((await requestAs(owner, `${download}?writer=3`)).status).toBe(400);

  const later = await getScene(owner, scene.id);
  expect((await requestAs(owner, apply, json('POST', {
    operationId: 'later', objectId: b.objectId, baseRevision: later.revision, spec,
    position: { x: 0.5, y: 0.05, z: 0.005 },
  }))).status).toBe(200);
  const replay = await requestAs(owner, download);
  expect(new Uint8Array(await replay.arrayBuffer())).toEqual(bytes);

  const edited = await getScene(owner, scene.id);
  const legacy = await requestAs(owner, apply, json('POST', {
    operationId: 'legacy-for-handoff', baseRevision: edited.revision,
    spec: proposeCadPart('panel width 20cm depth 10cm height 10cm'), position: { x: 1, y: 0.05, z: 0 },
  }));
  expect(legacy.status).toBe(200);
  const mixed = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json('POST', { name: 'Mixed CAD' }));
  expect(mixed.status).toBe(201);
  const mixedId = ((await mixed.json()) as { id: string }).id;
  const refused = await requestAs(owner, `/api/takes/${mixedId}/native-cad/step`);
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ error: 'Custom panel: legacy CAD v1 requires the flat STEP export' });
  expect(new Uint8Array(await (await requestAs(owner, download)).arrayBuffer())).toEqual(bytes);
});

it('keeps project CAD meshes for history and clears them on owner project deletion', async () => {
  const owner = await registerUser('cad-delete@example.test');
  const scene = await createScene(owner);
  const response = await requestAs(owner, `/api/scenes/${scene.id}/cad-parts/apply`, json('POST', {
    operationId: 'panel', baseRevision: scene.revision, spec: proposeCadPart('panel width 2m depth 20mm height 1m'),
  }));
  expect(response.status).toBe(200);
  const key = (await getScene(owner, scene.id)).objects[0].asset!;
  expect(await env.BUCKET.head(key)).not.toBeNull();
  const mesh = await requestAs(owner, `/api/assets/${key}`);
  expect(mesh.status).toBe(200);
  expect(new TextDecoder().decode((await mesh.arrayBuffer()).slice(0, 4))).toBe('glTF');
  const other = await registerUser('cad-delete-other@example.test');
  expect((await requestAs(other, `/api/assets/${key}`)).status).toBe(403);
  const removed = await requestAs(owner, `/api/projects/${scene.projectId}`, { method: 'DELETE' });
  expect(removed.status).toBe(204);
  // Kept while the project can be restored.
  expect(await env.BUCKET.head(key)).not.toBeNull();
  await expireDeleted();
  expect(await env.BUCKET.head(key)).toBeNull();
});

it('saves the notched planar panel and keeps its durable feature IDs through a pocket edit', async () => {
  const { supplementalStepFixtures } = await import('../../shared/native-cad/assembly-fixture');
  const recipe = structuredClone(supplementalStepFixtures[0].definitions[0].recipe);
  if (recipe.version !== 2) throw new Error('Expected planar panel fixture');
  const owner = await registerUser('cad-planar@example.test');
  const scene = await createScene(owner);
  const route = `/api/scenes/${scene.id}/cad-parts/apply`;
  const created = await requestAs(owner, route, json('POST', {
    operationId: 'planar-panel', baseRevision: scene.revision, spec: recipe,
  }));
  expect(created.status).toBe(200);
  const first = await created.json() as CadApplyReceipt;
  expect(first.params.volumeM3).toBeCloseTo(0.178, 12);
  expect(first.params.featureIds).toEqual(expect.arrayContaining(['outline', 'depth', 'opening', 'pocket']));
  const invalid = structuredClone(recipe);
  invalid.pockets[0].depth = 0.11;
  const reply = await requestAs(owner, route, json('POST', {
    operationId: 'overdepth-pocket', objectId: first.objectId, baseRevision: first.sceneRevision, spec: invalid,
  }));
  expect(reply.status).toBe(400);
  expect((await getScene(owner, scene.id)).objects[0].params).toEqual(first.params);
  recipe.pockets[0].depth = 0.025;
  const applied = await requestAs(owner, route, json('POST', {
    operationId: 'shallower-pocket', objectId: first.objectId, baseRevision: first.sceneRevision, spec: recipe,
  }));
  expect(applied.status).toBe(200);
  const second = await applied.json() as CadApplyReceipt;
  expect(second.params.volumeM3).toBeCloseTo(0.181, 12);
  expect(second.params.featureIds).toEqual(first.params.featureIds);
  expect(second.params.meshSha256).not.toBe(first.params.meshSha256);
});
