import { constructCadPart, type CadPartSpec } from '../../shared/cad-part';
import { evaluatePlanarCad } from '../../shared/native-cad/planar';
import { evaluateAnalyticCad } from '../../shared/native-cad/analytic';
import { CAD_KIND, cadShape, type CadApplyInput, type CadApplyReceipt, type SavedCadParams } from '../../shared/native-cad/saved';
import { canonicalJson, sha256Hex } from '../../shared/export/take-publication';
import { blockoutSettings, type Scene, type SceneObjectInput, type SceneOp } from '../../shared/scene';
import type { Env } from '../env';
import { ApiError } from '../lib/errors';
import { writeLayoutGlb } from './export/glb';
import { nativeCadGlb } from './export/native-cad-glb';
import { userRoot } from '../lib/storage-keys';

function legacyFeatureIds(recipe: CadPartSpec) {
  const features = recipe.components.flatMap(component => [
    component.id,
    ...component.subtract.map(cut => {
      if (!cut.id) throw new Error(`Assign a stable cut ID in component ${component.id} before applying`);
      return `${component.id}:${cut.id}`;
    }),
  ]);
  if (new Set(features).size !== features.length) throw new Error('CAD feature IDs must be unique');
  return features;
}

async function evaluate(scene: Scene, raw: SavedCadParams['recipe']) {
  if (raw.version === 1) {
    const result = constructCadPart(raw);
    const objects = result.solids.map(solid => ({
      id: solid.id, name: solid.name, position: solid.center, size: solid.size,
      rotation: { x: 0, y: 0, z: 0 }, kind: 'box', group: 'set' as const, role: '',
      provenance: 'exact' as const, status: 'draft' as const, locked: false,
      material: solid.material, visible: true, params: {}, asset: null, parentId: null, notes: null,
    }));
    return {
      bytes: writeLayoutGlb({ ...scene, id: 'native-cad-v1', title: 'Native CAD v1', revision: 0, settings: {}, objects }),
      name: result.spec.name, recipe: result.spec, featureIds: legacyFeatureIds(result.spec),
      evaluator: 'restricted-box-brep-v1', bounds: result.bounds, volumeM3: result.volumeM3,
      provenance: raw.source.assumed || raw.source.kind === 'generated-proposal' ? 'assumed' as const : 'authored' as const,
    };
  }
  const result = raw.version === 2 ? evaluatePlanarCad(raw) : evaluateAnalyticCad(raw);
  const glb = await nativeCadGlb(result);
  // Use the evaluated metric envelope, independent of the scene's saved pose.
  const axes = [0, 1, 2];
  const bounds = {
    min: axes.map(axis => Math.min(...result.vertices.map(vertex => vertex[axis]))),
    max: axes.map(axis => Math.max(...result.vertices.map(vertex => vertex[axis]))),
  };
  return {
    bytes: glb.bytes, name: result.spec.id, recipe: result.spec, featureIds: result.featureIds,
    evaluator: result.evaluator, bounds, volumeM3: result.volumeM3, provenance: 'authored' as const,
  };
}

const meshPrefix = (userId: string, projectId: string) => `${userRoot(userId)}projects/${projectId}/cad/`;

export async function deleteProjectCadMeshes(env: Env, userId: string, projectId: string) {
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix: meshPrefix(userId, projectId), cursor });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map(object => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

export async function prepareCadApply(env: Env, scene: Scene, userId: string, input: CadApplyInput) {
  const requestDigest = await sha256Hex(canonicalJson(input));
  const existing = await env.DB.prepare(
    'SELECT receipt, request_digest FROM cad_operations WHERE scene_id = ? AND operation_id = ?',
  ).bind(scene.id, input.operationId).first<{receipt: string; request_digest: string}>();
  if (existing) {
    if (existing.request_digest !== requestDigest) throw new ApiError(409, 'CAD operation ID already has different input');
    return { replay: JSON.parse(existing.receipt) as CadApplyReceipt } as const;
  }
  if (scene.revision !== input.baseRevision) throw new ApiError(409, 'Scene revision changed; reload and retry');
  if (blockoutSettings(scene).structureLocked) throw new ApiError(409, 'Scene structure is locked');
  const objectId = input.objectId ?? `cad-${input.operationId}`;
  const before = scene.objects.find(object => object.id === objectId);
  if (input.objectId && !before) throw new ApiError(404, 'Saved CAD object not found');
  if (before && (!input.objectId || before.kind !== CAD_KIND)) throw new ApiError(409, 'CAD object identity is already in use');
  if (before?.locked) throw new ApiError(409, 'CAD object is locked');

  let recipe: SavedCadParams['recipe'];
  if ('restoreOperationId' in input) {
    const record = await env.DB.prepare(
      'SELECT receipt FROM cad_operations WHERE scene_id = ? AND object_id = ? AND operation_id = ?',
    ).bind(scene.id, objectId, input.restoreOperationId).first<{receipt: string}>();
    if (!record) throw new ApiError(404, 'CAD history revision not found');
    recipe = (JSON.parse(record.receipt) as CadApplyReceipt).params.recipe;
  } else recipe = input.spec;

  let artifact: Awaited<ReturnType<typeof evaluate>>;
  try {
    artifact = await evaluate(scene, recipe);
  } catch (error) {
    throw new ApiError(400, error instanceof Error ? error.message : 'Invalid CAD feature geometry');
  }
  const recipeSha256 = await sha256Hex(canonicalJson(artifact.recipe));
  const meshSha256 = await sha256Hex(artifact.bytes);
  const asset = `${meshPrefix(userId, scene.projectId)}${meshSha256}.glb`;
  const written = await env.BUCKET.put(asset, Uint8Array.from(artifact.bytes), {
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'model/gltf-binary' },
  });
  if (!written) {
    const stored = await env.BUCKET.get(asset);
    if (!stored || await sha256Hex(new Uint8Array(await stored.arrayBuffer())) !== meshSha256) {
      throw new ApiError(409, 'Stored CAD display mesh does not match its digest');
    }
  }
  const { min, max } = artifact.bounds;
  const size = { width: max[0] - min[0], height: max[1] - min[1], depth: max[2] - min[2] };
  const position = input.position ?? before?.position ?? { x: 0, y: size.height / 2, z: 0 };
  const params: SavedCadParams = {
    contract: 'scenographist.saved-cad/v1', recipe: artifact.recipe, recipeSha256, meshSha256,
    featureIds: artifact.featureIds, evaluator: artifact.evaluator, operationId: input.operationId,
    volumeM3: artifact.volumeM3, displayCenterM: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2], units: 'm', fidelity: 'unreviewed', provenance: artifact.provenance,
  };
  const object: SceneObjectInput = {
    id: objectId, kind: CAD_KIND, name: artifact.name, parentId: null, group: 'set', role: 'CAD',
    position, size, rotation: { x: 0, y: 0, z: 0 }, params,
    asset, material: null, status: 'draft', notes: null, visible: true, locked: false,
  };
  const ops: SceneOp[] = before ? [
    { type: 'set params', id: objectId, params },
    { type: 'resize', id: objectId, size },
    { type: 'set asset', id: objectId, asset },
    ...(input.position ? [{ type: 'move' as const, id: objectId, position }] : []),
  ] : [{ type: 'add', object }];
  const receipt: CadApplyReceipt = { operationId: input.operationId, objectId, sceneRevision: scene.revision + 1, params, shapeSha256: await sha256Hex(canonicalJson(cadShape(artifact.recipe))) };
  return { ops, receipt, requestDigest } as const;
}
