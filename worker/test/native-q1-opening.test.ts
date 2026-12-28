import { expect, it } from 'vitest';
import { Q1_FIXTURE } from '../../shared/acceptance/q1-fixture';
import { fixtureTake } from '../../native/render/testing/fixture';
import { buildFrozenNativeTake, compileFrozenNativeTake } from '../../shared/native/frozen-take';
import { nativeDigest } from '../../shared/native/recipe';
import corners from '../../tests/fixtures/native-takes/q1-opening-corners.json';
import spec from '../../docs/native-compiled-take.md?raw';

/** Seal and compile the Q1 opening of one take, from its canonical dimensions and historical pose. */
async function q1(label: 'A' | 'B') {
  const { opening, takes, base } = Q1_FIXTURE;
  const fixture = fixtureTake({ take: label });
  const source = fixture.manifest.instances.find(instance => instance.id === opening.id)!;
  const height = Number(opening.outer.h);
  const sealed = await buildFrozenNativeTake({
    projectId: fixture.manifest.source.projectId, sceneId: base.sceneId, ...takes[label],
  }, {
    version: 1, units: 'm', id: base.sceneId, revision: takes[label].sceneRevision,
    definitions: [{
      version: 1, units: 'm', id: opening.id, revision: takes[label].sceneRevision,
      name: 'Framed opening', kind: 'frame', width: Number(opening.outer.w), height,
      depth: Number(opening.outer.d), openingWidth: Number(opening.aperture[label].w),
      openingHeight: Number(opening.aperture[label].h),
    }],
    instances: [{
      id: source.id, definitionId: opening.id, parentId: source.parentId,
      position: [source.position_m.x, source.position_m.y - height / 2, source.position_m.z],
      rotation: [source.rotation_deg.x, source.rotation_deg.y, source.rotation_deg.z],
      locked: false, materialOverrides: {},
    }],
  }, []);
  const compile = () => compileFrozenNativeTake(sealed.manifest, sealed.digest, async digest => sealed.files.get(digest) ?? null);
  return { source, sealed, compile, result: await compile() };
}

it('derives A/B aperture corners from Q1 dimensions and the historical fixture poses', async () => {
  const { opening } = Q1_FIXTURE;
  const results = await Promise.all((['A', 'B'] as const).map(async label => {
    const { source, sealed, compile, result } = await q1(label);
    expect(result.bytes).toEqual((await compile()).bytes);
    const aperture = result.compiled.instances[0].openingCorners!;
    expect(aperture.map(point => point[0])).toEqual(aperture.map(() => source.position_m.x));
    expect(aperture[1][2] - aperture[0][2]).toBeCloseTo(-Number(opening.aperture[label].w), 12);
    expect(aperture[2][1] - aperture[1][1]).toBeCloseTo(Number(opening.aperture[label].h), 12);
    expect(sealed.manifest.definitions[0].volumeM3).toBeCloseTo(Number(opening.volume[label]), 12);
    return result;
  }));
  expect(results[0].digest).not.toBe(results[1].digest);
  expect(results[0].compiled.instances[0].parts).toEqual(results[1].compiled.instances[0].parts);
});

it.each(['A', 'B'] as const)('take %s: the compiled form has exactly the manifest\'s instance and feature IDs (#445)', async label => {
  const { sealed, result: { compiled } } = await q1(label);
  expect(compiled.takeDigest).toBe(sealed.digest);
  const { composition, definitions } = sealed.manifest;
  expect(compiled.instances.map(instance => instance.id).sort()).toEqual(composition.instances.map(instance => instance.id).sort());
  for (const instance of compiled.instances) {
    const definition = definitions.find(candidate => candidate.id === instance.definitionId)!;
    expect(instance.parts.map(part => part.featureId).sort()).toEqual(definition.features.map(feature => feature.id).sort());
    expect(instance.parts).toHaveLength(4);
  }
});

it('publishes the A/B opening corners that a render check reads, bound to their takes (#445)', async () => {
  const takes = await Promise.all((['A', 'B'] as const).map(async label => {
    const { sealed, result } = await q1(label);
    const { id, openingCorners } = result.compiled.instances[0];
    return [label, { takeDigest: sealed.digest, compiledDigest: result.digest, instanceId: id, corners: openingCorners }];
  }));
  expect({ ...corners, takes: Object.fromEntries(takes) }).toEqual(corners);
});

/** Every field path in a value: `[]` for list items, `*` for keys that are IDs. Points, optics, lighting and support are copied whole. */
function paths(value: unknown, at = ''): string[] {
  if (/^(cameraLighting|instances|scene)\b.*\.(position|rotation|optics|lighting|support|size|params)$/.test(at) || value === null || typeof value !== 'object') return [at];
  if (Array.isArray(value)) return value.length && typeof value[0] === 'object' && !Array.isArray(value[0])
    ? value.flatMap(item => paths(item, `${at}[]`)) : [at];
  const keyed = /\.(materialOverrides|partEdits)$/.test(at);
  return Object.entries(value).flatMap(([key, item]) => paths(item, `${at}${at ? '.' : ''}${keyed ? '*' : key}`));
}

it('the written specification lists every compiled field and no other (#445)', async () => {
  const pose = { name: 'x', position: { x: 0, y: 1, z: 2 }, rotation: { x: 0, y: 0, z: 0 }, visible: true };
  const size = { width: 1, depth: 1, height: 1 }, file = Uint8Array.from([1, 2, 3]), digest = await nativeDigest(file);
  const sealed = await buildFrozenNativeTake({ projectId: 'p', sceneId: 's', takeId: 't', sceneRevision: 1 }, {
    version: 1, units: 'm', id: 'w', revision: 0,
    definitions: [{ version: 1, units: 'm', id: 'frame', revision: 0, name: 'Frame', kind: 'frame', width: 3, height: 2, depth: 0.1, openingWidth: 2, openingHeight: 1.5 }],
    instances: [{ id: 'one', parentId: null, definitionId: 'frame', position: [0, 0, 0], rotation: [0, 0, 0], locked: false,
      materialOverrides: { 'native:frame:right': 'red' }, partEdits: { 'native:frame:right': { name: 'Post', locked: false } } }],
  }, [{ id: 'red', name: 'Paint', color: '#ff0000', roughness: 0.5, metalness: 0 }], { cameraLighting: {
    cameras: [{ id: 'cam', ...pose, optics: { sensorFormat: 'S35', sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 35, focusDistance: 3, aperture: 2.8, aspect: '16:9' } }],
    fixtures: [{ id: 'fill', ...pose, lighting: { type: 'fresnel', mode: 'Dimmer', channel: 1, universe: 1, address: 12, colour: '#ffeecc', purpose: 'Fill',
      positionId: 'rig', offset: 0.5, focus: { x: 0, y: 1, z: 2 }, beamAngle: 35 } }],
    positions: [{ id: 'rig', ...pose, support: { type: 'bar', label: 'LX1', height: 4, length: 6 } }],
  }, scene: {
    objects: [{ id: 'statue', ...pose, kind: 'box', parentId: null, size, provenance: 'visual only', params: {}, materialId: 'red', fidelity: 'file', files: [{ role: 'asset', sha256: digest }] }],
    files: [{ sha256: digest, byteLength: 3, mediaType: 'model/gltf-binary', textures: [{ image: 0, sha256: digest, byteLength: 3, mediaType: 'image/png' }] }],
    materials: [{ id: 'red', name: 'Paint', color: '#ff0000', roughness: 0.5, metalness: 0 }],
    collision: [{ objectId: 'statue', shape: 'box', position: pose.position, rotation: pose.rotation, size, visualOnly: true }],
  } });
  const { compiled } = await compileFrozenNativeTake(sealed.manifest, sealed.digest, async hash => hash === digest ? file : sealed.files.get(hash) ?? null);
  const listed = spec.split('\n').flatMap(line => /^\| `([^`]+)` \|/.exec(line)?.[1] ?? []);
  expect(new Set(listed).size).toBe(listed.length);
  expect([...listed].sort()).toEqual([...new Set(paths(compiled))].sort());
});
