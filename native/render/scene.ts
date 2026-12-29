/**
 * Resolves a verified take into world-space triangles (#391). Mesh units are
 * converted to metres here and nowhere else; instance transforms compose with
 * their parents in SOURCE_FRAME (R = Rz · Ry · Rx, degrees).
 */
import { add, cross, mulVec, normalize, rotationXYZ, sub, type Mat3, type Vec3 } from './math';
import type { TakeInstance, TakeLight, TextureWrap, VerifiedTake } from './take-manifest';

export const UNIT_TO_METRES = { metres: 1, millimetres: 0.001 } as const;

export interface Triangle { p: [Vec3, Vec3, Vec3]; uv: [[number, number], [number, number], [number, number]]; normal: Vec3; instance: number; material: number }
export interface ResolvedScene {
  takeId: string; takeDigest: string;
  instances: { id: string; name: string; proxy: boolean; kind?: string }[];
  materials: { id: string; version: number; base: Vec3; unlit: boolean; texture: { width: number; height: number; linear: Float32Array; wrap?: [TextureWrap, TextureWrap] } | null }[];
  lights: { id: string; revision: number; position: Vec3; color: Vec3; intensityCd: number; beam?: { direction: Vec3; beamAngle: number; fieldAngle?: number } }[];
  triangles: Triangle[];
  /** Units are applied exactly once per mesh vertex; recorded so a test can prove it. */
  unitConversions: number;
}

const v = (p: { x: number; y: number; z: number }): Vec3 => [p.x, p.y, p.z];

interface Transform { r: Mat3; s: Vec3; t: Vec3 }
const apply = (x: Transform, p: Vec3): Vec3 => add(mulVec(x.r, [p[0] * x.s[0], p[1] * x.s[1], p[2] * x.s[2]]), x.t);

/** Lights become renderer parameters: position in metres, linear colour, intensity in candela. */
export const lightParams = (l: TakeLight) => ({ id: l.id, revision: l.revision, position: v(l.position_m), color: [...l.colorLinear] as Vec3, intensityCd: l.intensityCd, ...(l.beam ? { beam: { ...l.beam, direction: v(l.beam.direction) } } : {}) });

export function resolveScene(take: VerifiedTake, options: { allowProxies?: readonly string[] } = {}): ResolvedScene {
  const m = take.manifest;
  const meshById = new Map(m.meshes.map(x => [x.id, x]));
  const instById = new Map(m.instances.map(x => [x.id, x]));
  const instances = [...m.instances].sort((a, b) => (a.id < b.id ? -1 : 1));
  const materials = [...m.materials].sort((a, b) => (a.id < b.id ? -1 : 1));
  const matIndex = new Map(materials.map((x, i) => [x.id, i]));
  let unitConversions = 0;
  // Each mesh is converted to metres once, then shared by every instance that uses it.
  const meshMetres = new Map<string, { pos: Vec3[]; uv: [number, number][]; idx: number[]; faces?: string[] }>();
  for (const [id, data] of Array.from(take.meshes)) {
    const k = UNIT_TO_METRES[data.units];
    if (k === undefined) throw new Error(`Mesh ${id} declares unknown units`);
    const pos: Vec3[] = [];
    for (let i = 0; i < data.positions.length; i += 3) { pos.push([data.positions[i] * k, data.positions[i + 1] * k, data.positions[i + 2] * k]); unitConversions++; }
    const uv: [number, number][] = [];
    for (let i = 0; i < data.uvs.length; i += 2) uv.push([data.uvs[i], data.uvs[i + 1]]);
    meshMetres.set(id, { pos, uv, idx: data.indices, faces: data.faceMaterials });
  }
  const chain = (inst: TakeInstance): Transform[] => {
    const out: Transform[] = [];
    for (let cur: TakeInstance | undefined = inst, depth = 0; cur; cur = cur.parentId ? instById.get(cur.parentId) : undefined, depth++) {
      if (depth > 32) throw new Error(`Instance ${inst.id} has a parent cycle`);
      out.push({ r: rotationXYZ(cur.rotation_deg), s: v(cur.scale), t: v(cur.position_m) });
    }
    return out; // local first, then parents
  };
  const triangles: Triangle[] = [];
  instances.forEach((inst, index) => {
    const mesh = meshMetres.get(inst.meshId)!;
    const proxy = meshById.get(inst.meshId)!.fidelity === 'proxy';
    if (proxy && !options.allowProxies?.includes(inst.meshId)) throw Object.assign(new Error(`Mesh ${inst.meshId} is a proxy; a full render needs the exact asset or an approved proxy preview`), { code: 'proxy', assetId: inst.meshId });
    const xs = chain(inst);
    const world = mesh.pos.map(p => xs.reduce((acc, x) => apply(x, acc), p));
    for (let i = 0; i < mesh.idx.length; i += 3) {
      const [a, b, c] = [mesh.idx[i], mesh.idx[i + 1], mesh.idx[i + 2]];
      const p: [Vec3, Vec3, Vec3] = [world[a], world[b], world[c]], material = matIndex.get(mesh.faces ? mesh.faces[i / 3] : inst.materialId);
      if (material === undefined) throw new Error(`Mesh ${inst.meshId} uses a material the take does not list`);
      triangles.push({ p, uv: [mesh.uv[a] ?? [0, 0], mesh.uv[b] ?? [0, 0], mesh.uv[c] ?? [0, 0]], normal: normalize(cross(sub(p[1], p[0]), sub(p[2], p[0]))), instance: index, material });
    }
  });
  const srgbToLinear = (c: number) => { const e = c / 255; return e <= 0.04045 ? e / 12.92 : Math.pow((e + 0.055) / 1.055, 2.4); };
  return {
    takeId: m.source.takeId, takeDigest: take.digest,
    instances: instances.map(i => ({ id: i.id, name: i.name, proxy: meshById.get(i.meshId)!.fidelity === 'proxy', ...(i.kind ? { kind: i.kind } : {}) })),
    materials: materials.map(x => {
      const tex = x.texture ? take.textures.get(x.texture.file)! : null;
      return { id: x.id, version: x.version, base: [...x.baseColorLinear] as Vec3, unlit: !!x.unlit, texture: tex ? { width: tex.width, height: tex.height, linear: Float32Array.from(tex.rgb, srgbToLinear), ...(x.texture!.wrap ? { wrap: x.texture!.wrap } : {}) } : null };
    }),
    lights: [...m.lights].sort((a, b) => (a.id < b.id ? -1 : 1)).map(lightParams),
    triangles, unitConversions,
  };
}
