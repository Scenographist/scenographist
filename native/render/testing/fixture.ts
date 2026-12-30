/**
 * The fixture scene as a real compiled take (#445): sealed and compiled by the
 * same code as a designer's take. Original geometry only. Sizes and places are
 * authored, not measured. The names and the framed opening come from the shared
 * acceptance fixture (#150 Q1); a raised blue object in front of a red panel,
 * one light and a fixed camera are what #391 asks for.
 *
 * Lengths are metres and positions are the middle of each object. The framed
 * opening is a native part, so it has no kind. The arrival graphic is an
 * uploaded model with a texture. Everything else is a scene object.
 */
import { createHash } from 'node:crypto';
import { packGlb } from '../../../shared/export/box-glb';
import { buildFrozenNativeTake, compileFrozenNativeTake } from '../../../shared/native/frozen-take';
import { encodeCompiledBundle } from '../compiled-take';
import { TICKS_PER_SECOND } from '../timebase';

type V = [number, number, number];
export const REVISION = { A: 7, B: 8 } as const;
/** The opening's outer size, its depth and its hole. */
export const OPENING = { width: 3, height: 2, depth: 0.1, apertureWidth: 2, apertureHeight: 1.5 };
/** An even cone, aimed at the stage. */
export const KEY_LIGHT = { position: [1.5, 4, 2] as V, focus: [0, 0.5, -1] as V, beamAngle: 120, candela: { A: 60, B: 90 } };
export const COLOURS = { grey: '#767676', red: '#e03838', ply: '#b39f89', blue: '#304fe6', amber: '#e6b33f', green: '#3fcb59', white: '#dadada', black: '#3f3f3f', pure: '#ffffff' };


/** The arrival graphic: a chart of four unlit sRGB colours, which must reach the picture unchanged. */
export const PATCHES: { name: string; srgb: V; uv: [number, number] }[] = [
  { name: 'patch-red', srgb: [200, 40, 40], uv: [0.25, 0.25] }, { name: 'patch-green', srgb: [40, 160, 60], uv: [0.75, 0.25] },
  { name: 'patch-blue', srgb: [40, 60, 180], uv: [0.25, 0.75] }, { name: 'patch-grey', srgb: [128, 128, 128], uv: [0.75, 0.75] },
];
export const CHART = { position: [2.2, 1.7, -2.9] as V, size: [1.2, 0.6, 0.02] as V };
/** A point on the chart's front, from its UV. */
export const chartPoint = ([u, v]: [number, number]): V => [CHART.position[0] + (u - 0.5) * CHART.size[0], CHART.position[1] + (0.5 - v) * CHART.size[1], CHART.position[2] + CHART.size[2] / 2];
/** The four colours as a 2 × 2 PNG. Fixed bytes, so the take's digest does not depend on a compressor. */
const CHART_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGM4oaGhscCGUcNmS4TLGQAeLQSeWC8NKQAAAABJRU5ErkJggg==', 'base64');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
/** A box of one surface, with its UVs across the +Z face: u to the right, v downwards. */
export function boxModel([w, h, d]: V, o: { png?: Uint8Array; /** Leave out the first triangles. */ skip?: number } = {}): Uint8Array {
  const c = Array.from({ length: 8 }, (_, k) => [k & 1 ? w / 2 : -w / 2, k & 2 ? h / 2 : -h / 2, k & 4 ? d / 2 : -d / 2]);
  const order = [4, 5, 7, 4, 7, 6, 1, 0, 2, 1, 2, 3, 5, 1, 3, 5, 3, 7, 0, 4, 6, 0, 6, 2, 6, 7, 3, 6, 3, 2, 0, 1, 5, 0, 5, 4].slice((o.skip ?? 0) * 3);
  const views = [Float32Array.from(c.flat()), Float32Array.from(c.flatMap(([x, y]) => [x / w + 0.5, 0.5 - y / h])), Uint32Array.from(order)].map(a => Buffer.from(a.buffer));
  if (o.png) views.push(Buffer.from(o.png));
  const starts = views.map((_, i) => views.slice(0, i).reduce((n, b) => n + b.length, 0));
  return packGlb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { metallicFactor: 0, ...(o.png ? { baseColorTexture: { index: 0 } } : {}) }, extensions: { KHR_materials_unlit: {} } }], extensionsUsed: ['KHR_materials_unlit'],
    ...(o.png ? { textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 }], images: [{ bufferView: 3, mimeType: 'image/png' }] } : {}),
    accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [-w / 2, -h / 2, -d / 2].map(Math.fround), max: [w / 2, h / 2, d / 2].map(Math.fround) }, { bufferView: 1, componentType: 5126, count: 8, type: 'VEC2' }, { bufferView: 2, componentType: 5125, count: order.length, type: 'SCALAR' }],
    bufferViews: views.map((b, i) => ({ buffer: 0, byteOffset: starts[i], byteLength: b.length })), buffers: [{ byteLength: views.reduce((n, b) => n + b.length, 0) }],
  }, Buffer.concat(views));
}

/** Exhibit 2 crosses the marker: x = -2.4 m at 0 s, 0 at 0.5 s (frame 12 at 24 fps), 2.4 m at 1 s. */
export const SHOT_MOTION = { startX: -2.4, endX: 2.4, z: 0.6, crossingSeconds: 0.5 };
/** A white square under its own narrow lamp, 3 m in front of it: brighter than white, in the ratio of the lamp's colour. */
export const BEACON = { position: [-1.9, 2.75, -2.9] as V, size: [0.3, 0.3, 0.02] as V, lamp: [-1.9, 2.75, 0.11] as V, colour: '#ffbc89', candela: 110 };

export interface FrozenObject { id: string; name: string; kind: string; parentId: string | null; position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; size: { width: number; height: number; depth: number }; visible: boolean; provenance: string; params: object; materialId: string | null; fidelity: string; files: object[] }
export interface FrozenOptions { take?: 'A' | 'B'; objects?: (list: FrozenObject[]) => FrozenObject[]; /** Leave out the framed opening. */ noOpening?: boolean; /** A stored model that an object uses. */ model?: Uint8Array;
  /** The shot of #392: exhibit 2 crosses a marker on the floor, beside the beacon. */ shot?: boolean;
  /** The same, but the key light fades to a quarter over 1.5 s, and a cue holds the score at 0.5 s until its Go. */ transition?: boolean }

const xyz = ([x, y, z]: V) => ({ x, y, z }), RAD = Math.PI / 180;
const object = (id: string, name: string, kind: string, materialId: string | null, position: V, [width, height, depth]: V, over: Partial<FrozenObject> = {}): FrozenObject =>
  ({ id, name, kind, parentId: null, position: xyz(position), rotation: xyz([0, 0, 0]), size: { width, height, depth }, visible: true, provenance: 'exact', params: {}, materialId, fidelity: 'authored', files: [], ...over });
/** What makes an object show a stored model. */
export const stored = (model: Uint8Array) => ({ fidelity: 'file', files: [{ role: 'asset', sha256: sha(model) }] });
/** A level camera that looks down its own -Z. The scene frame turns about X first, then Y. */
const camera = (id: string, name: string, eye: V, target: V, focalLength: number) => {
  const d = target.map((v, k) => v - eye[k]), far = Math.hypot(...d), [x, y, z] = d.map(v => v / far);
  return { id, name, position: xyz(eye), rotation: xyz([Math.asin(y) / RAD, Math.atan2(-x, -z) / RAD, 0]), visible: true,
    optics: { sensorFormat: 'Super 35 (4-perf)', sensorWidth: 24.89, sensorHeight: 18.66, focalLength, focusDistance: 5, aperture: 2.8, aspect: '16:9' } };
};

export async function frozenFixture(o: FrozenOptions = {}): Promise<{ bundle: Uint8Array; digest: string; frozenTakeDigest: string }> {
  const label = o.take ?? 'A', B = label === 'B', revision = REVISION[label], sceneId = 'authored-museum';
  const exhibit: V = [0.7, 0.7, 0.7], chart = boxModel(CHART.size, { png: CHART_PNG }), moving = !!(o.shot || o.transition), { startX, endX, z } = SHOT_MOTION;
  const objects = [
    object('floor', 'Floor', 'platform', 'grey', [0, -0.05, 0], [8, 0.1, 8]),
    object('screen', 'Projection surface', 'wall', 'red', [0, 1.5, -3], [3, 2, 0.1]),
    object('stand', 'Display stand', 'platform', 'ply', [0, 0.45, -1.2], [1.2, 0.9, 0.8]),
    // On the stand, in front of the panel: 0.9 to 1.6 m high.
    object('exhibit-1', 'Exhibit 1', 'volume', 'blue', [0, 1.25, -1.2], exhibit, { parentId: 'stand' }),
    object('exhibit-2', 'Exhibit 2', 'volume', B ? 'green' : 'amber', moving ? [startX, 0.35, z] : [2.6, 0.35, -0.5], exhibit, moving ? {} : { rotation: xyz([0, 30, 0]) }),
    object('graphic', 'Arrival graphic', 'prop', null, CHART.position, CHART.size, stored(chart)),
    object('speaker', 'Audio speaker', 'volume', 'black', [3.4, 0.5, -2.2], [0.5, 1, 0.5]),
    ...(moving ? [object('centre-marker', 'Centre marker', 'volume', 'pure', [0, 0.005, z + 0.6], [0.1, 0.01, 0.6]), object('beacon', 'Beacon', 'volume', 'pure', BEACON.position, BEACON.size)] : []),
  ];
  const lamp = (id: string, name: string, at: V, focus: V, beamAngle: number, candela: number, colour = '#ffffff') => ({ id, name, position: xyz(at), rotation: xyz([0, 0, 0]), visible: true,
    lighting: { type: 'profile', mode: 'Basic', channel: 1, universe: 1, address: 1, colour, purpose: '', positionId: null, offset: 0, focus: xyz(focus), beamAngle, lumens: candela * 2 * Math.PI * (1 - Math.cos((beamAngle / 2) * RAD)) } });
  const cue = (id: string, trigger: object, trackId: string, seconds: number, value: number) => ({ id, order: 0, trigger, changes: [{ trackId, curve: 'linear', points: [{ at: seconds * TICKS_PER_SECOND, value }] }] });
  const track = (id: string, kind: string, target: string, param: string, base: number) => ({ id, target: { kind, id: target }, param, base });
  const start = { type: 'time', at: 0 };
  const score = moving ? { version: 1, frameRate: { num: 24, den: 1 }, durationTicks: 10 * TICKS_PER_SECOND, loop: null,
    tracks: [track('cross', 'object', 'exhibit-2', 'move-x', 0), ...(o.transition ? [track('fade', 'light', 'key-light', 'intensity', 1)] : [])],
    cues: [cue('cue-cross', start, 'cross', 1, endX - startX), ...(o.transition ? [cue('cue-fade', start, 'fade', 1.5, 0.25), { id: 'cue-hold', order: 1, trigger: { type: 'manual', at: TICKS_PER_SECOND / 2 }, changes: [] }] : [])],
  } : undefined;
  const { width, height, depth, apertureWidth, apertureHeight } = OPENING, { position, focus, beamAngle, candela } = KEY_LIGHT;
  const shown = o.objects ? o.objects(objects) : objects, models = [chart, ...(o.model ? [o.model] : [])].filter(m => shown.some(x => (x.files as { sha256: string }[]).some(f => f.sha256 === sha(m))));
  const sealed = await buildFrozenNativeTake({ projectId: 'fixture', sceneId, takeId: B ? 'take-b' : 'take-a', sceneRevision: revision }, { version: 1, units: 'm', id: sceneId, revision,
    definitions: o.noOpening ? [] : [{ version: 1, units: 'm', id: 'opening', revision, name: 'Framed opening', kind: 'frame', width, height, depth, openingWidth: apertureWidth, openingHeight: apertureHeight }],
    // Its width runs along Z. Take B moves it 0.5 m.
    instances: o.noOpening ? [] : [{ id: 'opening', definitionId: 'opening', parentId: null, position: [-3.2, 0, B ? -0.5 : -1], rotation: [0, 90, 0], locked: false, materialOverrides: {} }],
  }, [], {
    score,
    cameraLighting: {
      cameras: [camera('cam-1', 'Entry view', [0, 1.4, 4], [0, 1.2, -3], 15), camera('cam-2', 'Side view', [4.5, 2.2, 2], [-1, 0.8, -1.5], 13.5)],
      fixtures: [lamp('key-light', 'Key light', position, focus, beamAngle, candela[label]), ...(moving ? [lamp('beacon-light', 'Beacon light', BEACON.lamp, BEACON.position, 8, BEACON.candela, BEACON.colour)] : [])],
      positions: [],
    },
    scene: {
      objects: shown, collision: [],
      files: models.map(m => ({ sha256: sha(m), byteLength: m.length, mediaType: 'model/gltf-binary', textures: m === chart ? [{ image: 0, sha256: sha(CHART_PNG), byteLength: CHART_PNG.length, mediaType: 'image/png' }] : [] })),
      materials: Object.entries(COLOURS).map(([id, color]) => ({ id, name: id, color, roughness: 1, metalness: 0 })),
    },
  });
  const files = new Map([...Array.from(sealed.files), ...models.map(m => [sha(m), m] as const)]);
  const { bytes, digest } = await compileFrozenNativeTake(sealed.manifest, sealed.digest, async hash => files.get(hash) ?? null);
  return { bundle: encodeCompiledBundle(bytes, files), digest, frozenTakeDigest: sealed.digest };
}

interface Bundle { compiled: any; files: Record<string, string> }
/** A bundle whose content was changed afterwards. With `resealed` the changed file is pinned anew, so later checks are reached. */
export function tampered(bundle: Uint8Array, change: (b: Bundle) => void): { bundle: Uint8Array; resealed: string } {
  const outer = JSON.parse(Buffer.from(bundle).toString('utf8')) as { compiled: string; files: Record<string, string> };
  const inner: Bundle = { compiled: JSON.parse(Buffer.from(outer.compiled, 'base64').toString('utf8')), files: outer.files };
  change(inner);
  const compiled = Buffer.from(JSON.stringify(inner.compiled));
  return { bundle: Buffer.from(JSON.stringify({ ...outer, compiled: compiled.toString('base64'), files: inner.files })), resealed: sha(compiled) };
}
