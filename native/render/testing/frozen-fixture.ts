/**
 * The fixture scene as a real compiled take (#445): sealed and compiled by the
 * same code as a designer's take. Original geometry only. Sizes and places are
 * authored, not measured, and follow `fixture.ts`, which it replaces.
 *
 * Lengths are metres and positions are the middle of each object. The framed
 * opening is a native part, so it has no kind. Everything else is a scene
 * object with one.
 */
import { buildFrozenNativeTake, compileFrozenNativeTake } from '../../../shared/native/frozen-take';
import { encodeCompiledBundle } from '../compiled-take';

type V = [number, number, number];
export const REVISION = { A: 7, B: 8 } as const;
/** The opening's outer size, its depth and its hole. */
export const OPENING = { width: 3, height: 2, depth: 0.1, apertureWidth: 2, apertureHeight: 1.5 };
/** An even cone, aimed at the stage. */
export const KEY_LIGHT = { position: [1.5, 4, 2] as V, focus: [0, 0.5, -1] as V, beamAngle: 120, candela: { A: 60, B: 90 } };
export const COLOURS = { grey: '#767676', red: '#e03838', ply: '#b39f89', blue: '#304fe6', amber: '#e6b33f', green: '#3fcb59', white: '#dadada', black: '#3f3f3f' };

export interface FrozenObject { id: string; name: string; kind: string; parentId: string | null; position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; size: { width: number; height: number; depth: number }; visible: boolean; provenance: string; params: object; materialId: string | null; fidelity: string; files: object[] }
export interface FrozenOptions { take?: 'A' | 'B'; objects?: (list: FrozenObject[]) => FrozenObject[]; /** Leave out the framed opening. */ noOpening?: boolean; /** A stored model that an object uses. */ model?: { bytes: Uint8Array; sha256: string } }

const xyz = ([x, y, z]: V) => ({ x, y, z }), RAD = Math.PI / 180;
const object = (id: string, name: string, kind: string, materialId: string, position: V, [width, height, depth]: V, over: Partial<FrozenObject> = {}): FrozenObject =>
  ({ id, name, kind, parentId: null, position: xyz(position), rotation: xyz([0, 0, 0]), size: { width, height, depth }, visible: true, provenance: 'exact', params: {}, materialId, fidelity: 'authored', files: [], ...over });
/** A level camera that looks down its own -Z. The scene frame turns about X first, then Y. */
const camera = (id: string, name: string, eye: V, target: V, focalLength: number) => {
  const d = target.map((v, k) => v - eye[k]), far = Math.hypot(...d), [x, y, z] = d.map(v => v / far);
  return { id, name, position: xyz(eye), rotation: xyz([Math.asin(y) / RAD, Math.atan2(-x, -z) / RAD, 0]), visible: true,
    optics: { sensorFormat: 'Super 35 (4-perf)', sensorWidth: 24.89, sensorHeight: 18.66, focalLength, focusDistance: 5, aperture: 2.8, aspect: '16:9' } };
};

export async function frozenFixture(o: FrozenOptions = {}): Promise<{ bundle: Uint8Array; digest: string; frozenTakeDigest: string }> {
  const label = o.take ?? 'A', B = label === 'B', revision = REVISION[label], sceneId = 'authored-museum';
  const exhibit: V = [0.7, 0.7, 0.7];
  const objects = [
    object('floor', 'Floor', 'platform', 'grey', [0, -0.05, 0], [8, 0.1, 8]),
    object('screen', 'Projection surface', 'wall', 'red', [0, 1.5, -3], [3, 2, 0.1]),
    object('stand', 'Display stand', 'platform', 'ply', [0, 0.45, -1.2], [1.2, 0.9, 0.8]),
    // On the stand, in front of the panel: 0.9 to 1.6 m high.
    object('exhibit-1', 'Exhibit 1', 'volume', 'blue', [0, 1.25, -1.2], exhibit, { parentId: 'stand' }),
    object('exhibit-2', 'Exhibit 2', 'volume', B ? 'green' : 'amber', [2.6, 0.35, -0.5], exhibit, { rotation: xyz([0, 30, 0]) }),
    object('graphic', 'Arrival graphic', 'wall', 'white', [2.2, 1.7, -2.9], [1.2, 0.6, 0.02]),
    object('speaker', 'Audio speaker', 'volume', 'black', [3.4, 0.5, -2.2], [0.5, 1, 0.5]),
  ];
  const { width, height, depth, apertureWidth, apertureHeight } = OPENING, { position, focus, beamAngle, candela } = KEY_LIGHT;
  const sealed = await buildFrozenNativeTake({ projectId: 'fixture', sceneId, takeId: B ? 'take-b' : 'take-a', sceneRevision: revision }, { version: 1, units: 'm', id: sceneId, revision,
    definitions: o.noOpening ? [] : [{ version: 1, units: 'm', id: 'opening', revision, name: 'Framed opening', kind: 'frame', width, height, depth, openingWidth: apertureWidth, openingHeight: apertureHeight }],
    // Its width runs along Z. Take B moves it 0.5 m.
    instances: o.noOpening ? [] : [{ id: 'opening', definitionId: 'opening', parentId: null, position: [-3.2, 0, B ? -0.5 : -1], rotation: [0, 90, 0], locked: false, materialOverrides: {} }],
  }, [], {
    cameraLighting: {
      cameras: [camera('cam-1', 'Entry view', [0, 1.4, 4], [0, 1.2, -3], 15), camera('cam-2', 'Side view', [4.5, 2.2, 2], [-1, 0.8, -1.5], 13.5)],
      fixtures: [{ id: 'key-light', name: 'Key light', position: xyz(position), rotation: xyz([0, 0, 0]), visible: true, lighting: { type: 'profile', mode: 'Basic', channel: 1, universe: 1, address: 1, colour: '#ffffff', purpose: '', positionId: null, offset: 0,
        focus: xyz(focus), beamAngle, lumens: candela[label] * 2 * Math.PI * (1 - Math.cos((beamAngle / 2) * RAD)) } }],
      positions: [],
    },
    scene: {
      objects: o.objects ? o.objects(objects) : objects, collision: [],
      files: o.model ? [{ sha256: o.model.sha256, byteLength: o.model.bytes.length, mediaType: 'model/gltf-binary', textures: [] }] : [],
      materials: Object.entries(COLOURS).map(([id, color]) => ({ id, name: id, color, roughness: 1, metalness: 0 })),
    },
  });
  const files = new Map(sealed.files);
  if (o.model) files.set(o.model.sha256, o.model.bytes);
  const { bytes, digest } = await compileFrozenNativeTake(sealed.manifest, sealed.digest, async hash => files.get(hash) ?? null);
  return { bundle: encodeCompiledBundle(bytes, files), digest, frozenTakeDigest: sealed.digest };
}
