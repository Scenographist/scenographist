import { strToU8, zipSync } from 'fflate';
import { CAD_KIND } from '../../../shared/native-cad/saved';
import { FROZEN_STEP_MAX_DEFINITIONS, FROZEN_STEP_MAX_OCCURRENCES, stepPartEligibility } from '../../../shared/native-cad/step-handoff';
import { canonicalJson, sha256Hex } from '../../../shared/export/take-publication';
import type { Scene, SceneObject } from '../../../shared/scene';
import { ApiError } from '../../lib/errors';
import type { Env } from '../../env';
import { ownedTake } from '../takes';
import { apply, mul, rotationMatrix, type Mat3, type Vec3 } from './geometry';
import { nativeStepBundle, type NativeStepInput, type NativeStepWriter } from './native-step';

const vector = ({ x, y, z }: SceneObject['position']): Vec3 => [x, y, z];
const transpose = (matrix: Mat3): Mat3 => [0, 1, 2].map(i => matrix.map(row => row[i])) as Mat3;

function angles(matrix: Mat3): Vec3 {
  const y = Math.asin(Math.max(-1, Math.min(1, -matrix[2][0])));
  const ordinary = Math.abs(Math.cos(y)) > 1e-8;
  const x = ordinary ? Math.atan2(matrix[2][1], matrix[2][2]) : 0;
  const z = ordinary ? Math.atan2(matrix[1][0], matrix[0][0]) : Math.atan2(-matrix[0][1], matrix[1][1]);
  return [x * 180 / Math.PI, y * 180 / Math.PI, z * 180 / Math.PI];
}

function parentLocal(position: Vec3, rotation: SceneObject['rotation'], parent?: SceneObject) {
  if (!parent) return { position, rotation: vector(rotation) };
  const inverse = transpose(rotationMatrix(parent.rotation));
  const origin = vector(parent.position);
  const offset: Vec3 = [position[0] - origin[0], position[1] - origin[1], position[2] - origin[2]];
  return { position: apply(inverse, offset), rotation: angles(mul(inverse, rotationMatrix(rotation))) };
}

export async function frozenCadStep(env: Env, userId: string, takeId: string, writer: NativeStepWriter = 2) {
  const take = await ownedTake(env, userId, takeId);
  const scene = JSON.parse(take.snapshot) as Scene;
  const objects = new Map(scene.objects.map(object => [object.id, object]));
  const parts = scene.objects.filter(object => object.kind === CAD_KIND && object.visible)
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (!parts.length) throw new ApiError(422, 'The take has no visible applied CAD parts');
  if (parts.length > FROZEN_STEP_MAX_OCCURRENCES) throw new ApiError(422, 'The take exceeds the native STEP occurrence budget');
  const ancestorIds = new Set<string>();
  for (const part of parts) {
    let parent = part.parentId;
    const visited = new Set([part.id]);
    while (parent !== null) {
      if (visited.has(parent) || !objects.has(parent)) throw new ApiError(422, `The frozen CAD assembly has invalid ancestry for ${part.name}`);
      visited.add(parent);
      ancestorIds.add(parent);
      parent = objects.get(parent)!.parentId;
    }
  }
  if (parts.length + ancestorIds.size > FROZEN_STEP_MAX_OCCURRENCES) throw new ApiError(422, 'The take exceeds the native STEP hierarchy budget');
  const root = 'frozen-cad-assembly';
  const labels = new Map<string, string>();
  for (const id of Array.from(ancestorIds).sort()) labels.set(id, `g-${(await sha256Hex(id)).slice(0, 62)}`);
  const nodes: NativeStepInput['nodes'] = [{ id: root, name: scene.title.slice(0, 120), parentId: null,
    definitionId: null, position: [0, 0, 0], rotation: [0, 0, 0] }];
  const parentLabel = (object: SceneObject) => object.parentId ? labels.get(object.parentId)! : root;
  for (const [id, label] of Array.from(labels)) {
    const object = objects.get(id)!;
    const parent = object.parentId ? objects.get(object.parentId) : undefined;
    nodes.push({ id: label, name: object.name.slice(0, 120), definitionId: null,
      parentId: parentLabel(object), ...parentLocal(vector(object.position), object.rotation, parent) });
  }

  const definitions = new Map<string, NativeStepInput['definitions'][number]>();
  const instances = [];
  for (const object of parts) {
    const eligibility = stepPartEligibility(object.params);
    if (!eligibility.eligible) throw new ApiError(eligibility.status, `${object.name}: ${eligibility.reason}`);
    const { params } = eligibility;
    if (await sha256Hex(canonicalJson(params.recipe)) !== params.recipeSha256) {
      throw new ApiError(409, `The frozen CAD recipe for ${object.name} is unverified or mismatched`);
    }
    const id = `d-${params.recipeSha256.slice(0, 62)}`;
    if (!definitions.has(id)) definitions.set(id, { id, name: params.recipe.id, recipe: params.recipe });
    const nodeId = `p-${(await sha256Hex(object.id)).slice(0, 62)}`;
    const pose = vector(object.position);
    // Studio fits the preview about the displayed bounding-box centre. STEP
    // uses the authored workplane origin, so move the origin by that offset once.
    const center = apply(rotationMatrix(object.rotation), params.displayCenterM);
    const recipeOrigin: Vec3 = [pose[0] - center[0], pose[1] - center[1], pose[2] - center[2]];
    const isGroup = labels.has(object.id);
    const parent = isGroup ? object : object.parentId ? objects.get(object.parentId) : undefined;
    nodes.push({ id: nodeId, name: object.name.slice(0, 120),
      parentId: labels.get(object.id) ?? parentLabel(object), definitionId: id,
      ...parentLocal(recipeOrigin, object.rotation, parent) });
    instances.push({ objectId: object.id, parentObjectId: object.parentId, occurrenceId: nodeId,
      definitionId: id, operationId: params.operationId, recipeSha256: params.recipeSha256,
      displayMeshSha256: params.meshSha256, featureIds: params.featureIds });
  }
  if (definitions.size > FROZEN_STEP_MAX_DEFINITIONS) throw new ApiError(422, 'The take exceeds the native STEP definition budget');
  const input: NativeStepInput = {
    version: 1, units: 'm', frame: 'right-handed-Y-up', id: take.id,
    revision: take.scene_revision, name: scene.title.slice(0, 120), definitions: Array.from(definitions.values()), nodes,
  };
  const bundle = await nativeStepBundle(input, take.created_at, writer);
  const manifest = {
    ...bundle.manifest,
    schema: 'scenographist.frozen-cad-step/v1',
    source: { authority: 'owned-take-snapshot', takeId: take.id, sceneId: scene.id, projectId: scene.projectId,
      sceneRevision: take.scene_revision, snapshotSha256: await sha256Hex(canonicalJson(scene)) },
    instances,
    verification: 'unreviewed',
  };
  return zipSync({
    'assembly.step': strToU8(bundle.step),
    'recipe.json': strToU8(bundle.recipe),
    'manifest.json': strToU8(canonicalJson(manifest) + '\n'),
  }, { level: 6, mtime: new Date(1980, 0, 1) });
}
