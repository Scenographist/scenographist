/**
 * Private synthetic fixture for #391/#392. Original geometry only.
 *
 * Identities come from S12's shared acceptance fixture (#150 Q1), which
 * starts from the existing three-room installer fixture
 * (tests/fixtures/experience/museum.json, #298): scene `authored-museum`,
 * zones zone-0 "Arrival stand", zone-1 "Experience stand", zone-2 "Dwell",
 * objects graphic, screen, speaker and stand. Q1 adds a 3 × 2 × 0.10 m framed
 * opening with a centred 2 × 1.5 m aperture and two instances of one exhibit;
 * F5 asks for a floor, a raised blue object occluding a red panel, one light
 * and a fixed camera. Values are authored, not measured.
 */
import { COLOR_CONFIG, COLOR_CONFIG_DIGEST } from '../color';
import { encodeBundle, fileEntry, manifestDigest, TAKE_ADAPTER, type MeshFile, type TakeBundle, type TakeInstance, type TakeManifest, type TextureFile, type Xyz } from '../take-manifest';
import { SOURCE_FRAME } from '../../../shared/export/take-publication';
import { TICKS_PER_SECOND } from '../timebase';

const xyz = (x: number, y: number, z: number): Xyz => ({ x, y, z });

/** Axis-aligned box: 6 faces × 4 vertices with UVs (u left→right, v top→bottom as seen from outside). */
export function boxMesh(size: [number, number, number], centre: [number, number, number] = [0, 0, 0]) {
  const [hx, hy, hz] = size.map(s => s / 2), [cx, cy, cz] = centre;
  // Each face: origin corner (top-left seen from outside), u axis, v axis (downwards).
  const faces: [number[], number[], number[]][] = [
    [[-hx, hy, hz], [2 * hx, 0, 0], [0, -2 * hy, 0]], // +z (front)
    [[hx, hy, -hz], [-2 * hx, 0, 0], [0, -2 * hy, 0]], // -z
    [[hx, hy, hz], [0, 0, -2 * hz], [0, -2 * hy, 0]], // +x
    [[-hx, hy, -hz], [0, 0, 2 * hz], [0, -2 * hy, 0]], // -x
    [[-hx, hy, -hz], [2 * hx, 0, 0], [0, 0, 2 * hz]], // +y
    [[-hx, -hy, hz], [2 * hx, 0, 0], [0, 0, -2 * hz]], // -y
  ];
  const positions: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (const [o, u, v] of faces) {
    const base = positions.length / 3;
    for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      positions.push(cx + o[0] + u[0] * a + v[0] * b, cy + o[1] + u[1] * a + v[1] * b, cz + o[2] + u[2] * a + v[2] * b);
      uvs.push(a, b);
    }
    indices.push(base, base + 3, base + 1, base + 1, base + 3, base + 2);
  }
  return { positions, uvs, indices };
}
function merge(...parts: ReturnType<typeof boxMesh>[]) {
  const out = { positions: [] as number[], uvs: [] as number[], indices: [] as number[] };
  for (const p of parts) { const base = out.positions.length / 3; out.positions.push(...p.positions); out.uvs.push(...p.uvs); out.indices.push(...p.indices.map(i => i + base)); }
  return out;
}
/** Q1's framed opening: 3 m wide, 2 m high, 0.10 m deep, with a centred 2 × 1.5 m aperture. Origin at the opening's centre. */
export const OPENING = { width: 3, height: 2, depth: 0.1, apertureWidth: 2, apertureHeight: 1.5 };
export function openingMesh() {
  const { width: w, height: h, depth: d, apertureWidth: aw, apertureHeight: ah } = OPENING, side = (w - aw) / 2, rail = (h - ah) / 2;
  return merge(
    boxMesh([side, h, d], [-(aw + side) / 2, 0, 0]), boxMesh([side, h, d], [(aw + side) / 2, 0, 0]),
    boxMesh([aw, rail, d], [0, (ah + rail) / 2, 0]), boxMesh([aw, rail, d], [0, -(ah + rail) / 2, 0]),
  );
}

/** Patch chart texture: 2×2 sRGB code values. Unlit, so they must survive the view transform unchanged (±1 code). */
export const PATCHES: { name: string; srgb: [number, number, number]; uv: [number, number] }[] = [
  { name: 'patch-red', srgb: [200, 40, 40], uv: [0.25, 0.25] },
  { name: 'patch-green', srgb: [40, 160, 60], uv: [0.75, 0.25] },
  { name: 'patch-blue', srgb: [40, 60, 180], uv: [0.25, 0.75] },
  { name: 'patch-grey', srgb: [128, 128, 128], uv: [0.75, 0.75] },
];
const patchTexture: TextureFile = { width: 2, height: 2, rgb: PATCHES.flatMap(p => p.srgb) };

export interface FixtureOptions {
  take?: 'A' | 'B';
  /** Use a proxy (unapproved by default) scan for the speaker. */
  proxySpeaker?: boolean;
  /** Exhibit mesh units; the geometry is the same 1 m cube either way. */
  exhibitUnits?: 'millimetres' | 'metres';
  /** Override instance transforms (#392 shot frames move an exhibit). */
  instances?: (list: TakeInstance[]) => TakeInstance[];
  dropFile?: string;
  /** #392 shot elements: a centre marker, an HDR beacon, and exhibit-2 crossing the marker at project time 0.5 s. */
  shot?: boolean;
  /** S12's transition: the key light fades 60 → 15 cd over 1.5 s, and a manual cue holds project time at 0.5 s. */
  transition?: boolean;
}

/** Exhibit-2 moves along X at 4.8 m/s: x = -2.4 m at 0 s, 0 at 0.5 s (frame 12 at 24 fps), +2.4 m at 1 s. */
export const SHOT_MOTION = { startX: -2.4, endX: 2.4, z: 0.6, crossingSeconds: 0.5 };
export const HDR_BEACON: [number, number, number] = [4, 2, 1];

export const EXHIBIT_SCALE = 0.7;
export function fixtureTake(o: FixtureOptions = {}): { bundle: Uint8Array; manifest: TakeManifest; digest: string; raw: TakeBundle } {
  const B = o.take === 'B';
  const json = (x: unknown) => Buffer.from(JSON.stringify(x));
  const exhibitUnits = o.exhibitUnits ?? 'millimetres', k = exhibitUnits === 'millimetres' ? 1000 : 1;
  const cube = boxMesh([1, 1, 1]);
  const files: Record<string, Uint8Array> = {
    'meshes/box-unit.json': json({ units: 'metres', ...cube } satisfies MeshFile),
    'meshes/exhibit.json': json({ units: exhibitUnits, ...cube, positions: cube.positions.map(p => p * k) } satisfies MeshFile),
    // The stand carries its size in its mesh, so its child inherits a unit scale (scale composes down the hierarchy, as in glTF).
    'meshes/stand.json': json({ units: 'metres', ...boxMesh([1.2, 0.9, 0.8]) } satisfies MeshFile),
    'meshes/opening.json': json({ units: 'metres', ...openingMesh() } satisfies MeshFile),
    'textures/patch-chart-v1.json': json(patchTexture),
    ...(o.proxySpeaker ? { 'meshes/speaker-scan-proxy.json': json({ units: 'metres', ...boxMesh([1, 1, 1]) } satisfies MeshFile) } : {}),
  };
  const mediaType = (p: string) => (p.startsWith('textures/') ? 'application/vnd.scenographist.texture+json' : 'application/vnd.scenographist.mesh+json');
  const inst = (id: string, name: string, meshId: string, materialId: string, position: Xyz, scale: Xyz, rotation = xyz(0, 0, 0), parentId: string | null = null): TakeInstance =>
    ({ id, name, meshId, parentId, position_m: position, rotation_deg: rotation, scale, materialId });
  let instances: TakeInstance[] = [
    inst('floor', 'Floor', 'box-unit', 'floor-grey', xyz(0, -0.05, 0), xyz(8, 0.1, 8)),
    inst('screen', 'Projection surface', 'box-unit', 'panel-red', xyz(0, 1.5, -3), xyz(3, 2, 0.1)),
    inst('stand', 'Display stand', 'stand', 'stand-ply', xyz(0, 0.45, -1.2), xyz(1, 1, 1)),
    // Raised blue exhibit, parented to the stand: world centre (0, 0.45 + 0.8, -1.2) = (0, 1.25, -1.2) m, spanning y 0.9–1.6 m.
    inst('exhibit-1', 'Exhibit 1', 'exhibit', 'exhibit-blue', xyz(0, 0.8, 0), xyz(EXHIBIT_SCALE, EXHIBIT_SCALE, EXHIBIT_SCALE), xyz(0, 0, 0), 'stand'),
    inst('exhibit-2', 'Exhibit 2', 'exhibit', B ? 'exhibit-green' : 'exhibit-amber', xyz(2.6, 0.35, -0.5), xyz(EXHIBIT_SCALE, EXHIBIT_SCALE, EXHIBIT_SCALE), xyz(0, 30, 0)),
    // Q1 framed opening, rotated 90° about +Y so its width runs along Z. Take B moves the wall 0.5 m.
    inst('opening', 'Framed opening', 'opening', 'opening-white', xyz(-3.2, 1.0, B ? -0.5 : -1), xyz(1, 1, 1), xyz(0, 90, 0)),
    inst('graphic', 'Arrival graphic', 'box-unit', 'patch-chart', xyz(2.2, 1.7, -2.9), xyz(1.2, 0.6, 0.02)),
    inst('speaker', 'Audio speaker', o.proxySpeaker ? 'speaker-scan' : 'box-unit', 'speaker-black', xyz(3.4, 0.5, -2.2), xyz(0.5, 1, 0.5)),
  ];
  if (o.shot || o.transition) {
    instances = instances.map(i => (i.id === 'exhibit-2' ? { ...i, position_m: xyz(SHOT_MOTION.startX, 0.35, SHOT_MOTION.z), rotation_deg: xyz(0, 0, 0) } : i));
    instances.push(
      inst('centre-marker', 'Centre marker', 'box-unit', 'marker-white', xyz(0, 0.005, SHOT_MOTION.z + 0.6), xyz(0.1, 0.01, 0.6)),
      inst('beacon', 'HDR beacon', 'box-unit', 'beacon-hdr', xyz(-1.9, 2.75, -2.9), xyz(0.3, 0.3, 0.02)),
    );
  }
  if (o.instances) instances = o.instances(instances);
  if (o.dropFile) delete files[o.dropFile];
  const manifest: TakeManifest = {
    contract: TAKE_ADAPTER,
    source: { projectId: 'fixture', sceneId: 'authored-museum', takeId: B ? 'take-b' : 'take-a', takeNumber: B ? 2 : 1, sceneRevision: B ? 8 : 7 },
    frame: SOURCE_FRAME,
    color: { configDigest: COLOR_CONFIG_DIGEST, display: COLOR_CONFIG.display, view: COLOR_CONFIG.view },
    meshes: [
      { id: 'box-unit', file: 'meshes/box-unit.json', fidelity: 'exact' },
      { id: 'exhibit', file: 'meshes/exhibit.json', fidelity: 'exact' },
      { id: 'opening', file: 'meshes/opening.json', fidelity: 'exact' },
      { id: 'stand', file: 'meshes/stand.json', fidelity: 'exact' },
      ...(o.proxySpeaker ? [{ id: 'speaker-scan', file: 'meshes/speaker-scan-proxy.json', fidelity: 'proxy' as const }] : []),
    ],
    materials: [
      { id: 'floor-grey', version: 1, baseColorLinear: [0.18, 0.18, 0.18] },
      { id: 'panel-red', version: 1, baseColorLinear: [0.8, 0.04, 0.04] },
      { id: 'stand-ply', version: 1, baseColorLinear: [0.45, 0.35, 0.25] },
      { id: 'exhibit-blue', version: 1, baseColorLinear: [0.03, 0.08, 0.8] },
      B ? { id: 'exhibit-green', version: 1, baseColorLinear: [0.05, 0.6, 0.1] } : { id: 'exhibit-amber', version: 1, baseColorLinear: [0.8, 0.45, 0.05] },
      { id: 'opening-white', version: 1, baseColorLinear: [0.7, 0.7, 0.7] },
      { id: 'patch-chart', version: 1, baseColorLinear: [1, 1, 1], unlit: true, texture: { file: 'textures/patch-chart-v1.json', version: 1 } },
      { id: 'speaker-black', version: 1, baseColorLinear: [0.05, 0.05, 0.05] },
      ...(o.shot || o.transition ? [
        { id: 'marker-white', version: 1, baseColorLinear: [1, 1, 1] as [number, number, number], unlit: true },
        // Emission above 1.0 in scene-linear: it must survive in the half-float master and clip once in the review.
        { id: 'beacon-hdr', version: 1, baseColorLinear: HDR_BEACON, unlit: true },
      ] : []),
    ],
    instances,
    cameras: [
      { id: 'cam-1', revision: 3, name: 'Entry view', position_m: xyz(0, 1.4, 4), target_m: xyz(0, 1.2, -3), verticalFovDeg: 50, near_m: 0.1 },
      { id: 'cam-2', revision: 1, name: 'Side view', position_m: xyz(4.5, 2.2, 2), target_m: xyz(-1, 0.8, -1.5), verticalFovDeg: 55, near_m: 0.1 },
    ],
    lights: [{ id: 'key-light', revision: B ? 2 : 1, kind: 'point', position_m: xyz(1.5, 4, 2), colorLinear: [1, 1, 1], intensityCd: B ? 90 : 60 }],
    files: Object.entries(files).map(([p, b]) => fileEntry(p, mediaType(p), b)),
    ...(o.shot || o.transition ? { tracks: [
      { id: 'trk-exhibit-2-x', target: { kind: 'instance' as const, id: 'exhibit-2' }, param: 'position.x' as const, curve: 'linear' as const, keys: [{ tick: 0, value: SHOT_MOTION.startX }, { tick: TICKS_PER_SECOND, value: SHOT_MOTION.endX }] },
      ...(o.transition ? [{ id: 'trk-key-fade', target: { kind: 'light' as const, id: 'key-light' }, param: 'intensityCd' as const, curve: 'linear' as const, keys: [{ tick: 0, value: 60 }, { tick: TICKS_PER_SECOND * 1.5, value: 15 }] }] : []),
    ] } : {}),
    ...(o.transition ? { manualCues: [{ id: 'cue-hold-b', tick: TICKS_PER_SECOND / 2 }] } : {}),
  };
  if (o.dropFile) manifest.files.push(fileEntry(o.dropFile, mediaType(o.dropFile), Buffer.from('placeholder')));
  const raw: TakeBundle = { manifest, files: Object.fromEntries(Object.entries(files).map(([p, b]) => [p, Buffer.from(b).toString('base64')])) };
  return { bundle: encodeBundle(raw), manifest, digest: manifestDigest(manifest), raw };
}
