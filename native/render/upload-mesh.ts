/**
 * Reads an uploaded or generated GLB for the still renderer (#445), and fits it
 * to its object's saved box as Studio does: centred, one scale for all three
 * axes, resting on the base. It throws a plain reason for a file it cannot draw
 * faithfully in shape and colour; that object then stays a stand-in.
 */
import { createHash } from 'node:crypto';
import { applyMatrix, glbJson, glbParts, IDENTITY, multiply, trs } from '../../shared/glb-parts';
import { decodeTextureJpeg } from './jpeg';
import { decodeMeshopt, meshoptBytes, type MeshoptView } from './meshopt';
import { decodeTexturePng } from './png';
import type { MeshFile, TextureFile, TextureWrap } from './take-manifest';

type Box = { min: number[]; max: number[] };
/** One surface of one node, in the file's own scene space. */
interface Surface { node: number; mesh: number; material: number; positions: number[]; uvs: number[]; indices: number[]; box: Box }
export interface UploadMaterial { index: number; baseColorLinear: [number, number, number]; unlit: boolean; texture: { image: number; wrap: [TextureWrap, TextureWrap] } | null }
export interface Upload { surfaces: Surface[]; materials: Map<number, UploadMaterial>; textures: Map<number, TextureFile & { sha256: string }>; notShown: string[] }
/** A part's reference into its owner's file: a mesh index, or `node:<index>`. */
export type PartRef = number | string | null | undefined;

const MAX_TRIANGLES = 1_000_000;
/** The index of a surface without a material. */
const NO_MATERIAL = -1;
/** What a file may require and still be drawn. Any other required extension is refused. */
const READ = new Set(['KHR_mesh_quantization', 'KHR_texture_transform', 'KHR_materials_unlit', 'EXT_meshopt_compression', 'KHR_meshopt_compression']);
/** Two names of one form. The second also allows the newer coding, and the data says which it is. */
const MESHOPT = ['EXT_meshopt_compression', 'KHR_meshopt_compression'];
/** All compressed data of one file, once unpacked. */
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
const COLOUR_ONLY = /^KHR_(materials_|lights_punctual$)/;
const WRAPS: Record<number, TextureWrap> = { 10497: 'repeat', 33071: 'clamp', 33648: 'mirror' };
/** The two image forms that glTF itself allows. */
const IMAGES: Record<string, (data: Uint8Array) => TextureFile> = { 'image/png': decodeTexturePng, 'image/jpeg': decodeTextureJpeg };
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3 };

type Extensions = Record<string, unknown>;
interface TextureRef { index: number; texCoord?: number; extensions?: Extensions }
interface Gltf {
  scene?: number; scenes?: { nodes?: number[] }[]; extensionsRequired?: string[]; buffers?: { uri?: string }[];
  nodes?: { mesh?: number; children?: number[]; skin?: number; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; extensions?: Extensions }[];
  meshes?: { primitives?: { attributes?: Record<string, number>; indices?: number; material?: number; mode?: number; targets?: unknown[]; extensions?: Extensions }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean; sparse?: unknown }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; extensions?: Extensions }[];
  materials?: { pbrMetallicRoughness?: { baseColorFactor?: number[]; metallicFactor?: number; baseColorTexture?: TextureRef }; emissiveFactor?: number[]; normalTexture?: unknown; occlusionTexture?: unknown; alphaMode?: string; extensions?: Extensions }[];
  textures?: { source?: number; sampler?: number; extensions?: Extensions }[]; samplers?: { wrapS?: number; wrapT?: number }[]; images?: { uri?: string; bufferView?: number; mimeType?: string }[];
}

const boxOf = (points: readonly number[]): Box => {
  const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  points.forEach((v, i) => { box.min[i % 3] = Math.min(box.min[i % 3], v); box.max[i % 3] = Math.max(box.max[i % 3], v); });
  return box;
};
const cornersOf = ({ min, max }: Box) => Array.from({ length: 8 }, (_, k) => [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]]);

export function readUpload(bytes: Uint8Array): Upload {
  const document = glbJson(bytes), json = document as unknown as Gltf, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), bin = 28 + view.getUint32(12, true);
  const unread = json.extensionsRequired?.find(name => !READ.has(name) && !COLOUR_ONLY.test(name));
  if (unread) throw new Error(`it needs ${unread}`);
  glbParts(document); // Refuses a node that repeats, shears or cannot be placed.
  if (json.buffers?.some(b => b.uri !== undefined)) throw new Error('its data is not in its binary part');
  const place = (v: { buffer: number; byteOffset?: number; byteLength: number } | undefined) => {
    const from = v?.byteOffset ?? 0;
    if (!v || v.buffer !== 0 || !(from >= 0) || !(v.byteLength > 0) || bin + from + v.byteLength > bytes.byteLength) throw new Error('its data is incomplete');
    return bytes.subarray(bin + from, bin + from + v.byteLength);
  };
  const unpacked = new Map<number, Uint8Array>();
  // Each view must unpack to the length it states, so this bounds the whole file before any of it is unpacked.
  let stated = 0;
  for (const v of json.bufferViews ?? []) if (v.extensions) {
    // Anything but a whole number above 0, even in a view that nothing uses, could lower the sum.
    if (!Number.isSafeInteger(v.byteLength) || v.byteLength < 1) throw new Error('its data is incomplete');
    if ((stated += v.byteLength) > MAX_UNPACKED_BYTES) throw new Error('its shape is too large once unpacked');
  }
  const slice = (index: number | undefined): { data: Uint8Array; stride?: number } => {
    const v = index === undefined ? undefined : json.bufferViews?.[index], [name, ...more] = Object.keys(v?.extensions ?? {});
    if (!v || name === undefined) return { data: place(v), stride: v?.byteStride };
    if (more.length || !MESHOPT.includes(name)) throw new Error('its shape is compressed');
    // The view itself names a buffer that may be missing from the file. The extension says where the data is.
    const packed = v.extensions![name] as MeshoptView & { buffer: number; byteOffset?: number; byteLength: number };
    let data = unpacked.get(index!);
    if (!data) {
      if (meshoptBytes(packed) !== v.byteLength) throw new Error('its data is incomplete');
      unpacked.set(index!, data = decodeMeshopt(place(packed), packed));
    }
    return { data, stride: v.byteStride ?? (packed.mode === 'ATTRIBUTES' ? packed.byteStride : undefined) };
  };
  const values = (index: number, type: string): number[] => {
    const a = json.accessors?.[index];
    if (!a || a.type !== type || a.sparse !== undefined) throw new Error('its numbers are stored in a form that is not read');
    const [size, get, top] = ({
      5120: [1, 'getInt8', 127], 5121: [1, 'getUint8', 255], 5122: [2, 'getInt16', 32767], 5123: [2, 'getUint16', 65535], 5125: [4, 'getUint32', 1], 5126: [4, 'getFloat32', 1],
    } as Record<number, [number, 'getInt8' | 'getUint8' | 'getInt16' | 'getUint16' | 'getUint32' | 'getFloat32', number]>)[a.componentType] ?? [0, null, 1];
    if (!get) throw new Error('its numbers are stored in a form that is not read');
    const from = slice(a.bufferView), wide = WIDTH[type], stride = from.stride ?? wide * size, start = a.byteOffset ?? 0, data = new DataView(from.data.buffer, from.data.byteOffset, from.data.byteLength);
    if (!Number.isInteger(a.count) || a.count < 1 || start + (a.count - 1) * stride + wide * size > data.byteLength) throw new Error('its data is incomplete');
    const out = new Array<number>(a.count * wide);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < wide; k++) {
      const v = data[get](start + i * stride + k * size, true);
      out[i * wide + k] = a.normalized && a.componentType !== 5126 ? Math.max(-1, v / top) : v;
    }
    return out;
  };

  const notShown = new Set<string>(), materials = new Map<number, UploadMaterial>(), textures: Upload['textures'] = new Map();
  const uvSource = new Map<number, { set: number; offset: number[]; scale: number[] }>();
  const readMaterial = (index: number) => {
    if (materials.has(index)) return;
    const m = index === NO_MATERIAL ? {} : json.materials?.[index];
    if (!m) throw new Error('it names a material it does not hold');
    const pbr = m.pbrMetallicRoughness ?? {}, unlit = !!m.extensions?.KHR_materials_unlit, ref = pbr.baseColorTexture;
    if (!unlit && (pbr.metallicFactor ?? 1) > 0) notShown.add('metal is drawn as a matt colour');
    if (!unlit && m.emissiveFactor?.some(v => v > 0)) notShown.add('its own glow is not drawn');
    if (!unlit && (m.normalTexture || m.occlusionTexture)) notShown.add('its relief and shading textures are not drawn');
    if (m.alphaMode && m.alphaMode !== 'OPAQUE') notShown.add('its see-through areas are drawn solid');
    for (const name of Object.keys(m.extensions ?? {})) if (name !== 'KHR_materials_unlit') notShown.add(`${name} is not drawn`);
    let texture: UploadMaterial['texture'] = null;
    if (ref) {
      const t = json.textures?.[ref.index], image = t?.source === undefined ? undefined : json.images?.[t.source], decode = IMAGES[image?.mimeType ?? ''];
      if (!t || !image || !decode || Object.keys(t.extensions ?? {}).length) throw new Error('a colour texture is not a PNG or JPEG');
      const other = Object.keys(ref.extensions ?? {}).find(name => name !== 'KHR_texture_transform');
      const move = (ref.extensions?.KHR_texture_transform ?? {}) as { offset?: number[]; scale?: number[]; rotation?: number; texCoord?: number };
      if (other || move.rotation) throw new Error('a colour texture is placed in a way that is not read');
      if (!textures.has(t.source!)) {
        const { data } = slice(image.bufferView);
        let decoded: TextureFile;
        try { decoded = decode(data); } catch (e) { throw new Error(`a colour texture cannot be read (${(e as Error).message})`); }
        textures.set(t.source!, { ...decoded, sha256: createHash('sha256').update(data).digest('hex') });
      }
      const sampler = t.sampler === undefined ? {} : json.samplers?.[t.sampler] ?? {}, wrap = [sampler.wrapS ?? 10497, sampler.wrapT ?? 10497].map(w => WRAPS[w]) as [TextureWrap, TextureWrap];
      if (wrap.some(w => !w)) throw new Error('a colour texture is placed in a way that is not read');
      texture = { image: t.source!, wrap };
      uvSource.set(index, { set: move.texCoord ?? ref.texCoord ?? 0, offset: move.offset ?? [0, 0], scale: move.scale ?? [1, 1] });
    }
    materials.set(index, { index, baseColorLinear: (pbr.baseColorFactor ?? [1, 1, 1]).slice(0, 3) as [number, number, number], unlit, texture });
  };

  const surfaces: Surface[] = [];
  let triangles = 0;
  const visit = (index: number, parent: number[]) => {
    const node = json.nodes![index], extra = Object.keys(node.extensions ?? {});
    if (node.skin !== undefined) throw new Error('its shape follows a skeleton');
    if (extra.some(name => name !== 'KHR_lights_punctual')) throw new Error(`it needs ${extra.find(name => name !== 'KHR_lights_punctual')}`);
    if (extra.length) notShown.add('its own lights are not drawn');
    const world = multiply(parent, node.matrix ?? trs(node.translation, node.rotation, node.scale));
    if (node.mesh !== undefined) for (const p of json.meshes?.[node.mesh]?.primitives ?? []) {
      if ((p.mode ?? 4) !== 4) throw new Error('it holds shapes that are not separate triangles');
      if (p.targets?.length) throw new Error('its shape can change');
      if (p.extensions && Object.keys(p.extensions).length) throw new Error('its shape is compressed');
      const { POSITION, ...attributes } = p.attributes ?? {}, material = p.material ?? NO_MATERIAL;
      if (POSITION === undefined) throw new Error('a surface has no positions');
      readMaterial(material);
      if (attributes.COLOR_0 !== undefined) notShown.add('its painted corner colours are not drawn');
      const local = values(POSITION, 'VEC3'), corners = local.length / 3, indices = p.indices === undefined ? Array.from({ length: corners }, (_, i) => i) : values(p.indices, 'SCALAR');
      if (indices.length % 3 || indices.some(i => i >= corners)) throw new Error('a triangle has no such corner');
      if ((triangles += indices.length / 3) > MAX_TRIANGLES) throw new Error(`it has more than ${MAX_TRIANGLES} triangles`);
      const uv = uvSource.get(material), at = uv && attributes[`TEXCOORD_${uv.set}`];
      if (uv && at === undefined) throw new Error('a textured surface has no texture positions');
      const uvs = uv ? values(at!, 'VEC2').map((v, i) => v * uv.scale[i % 2] + uv.offset[i % 2]) : new Array<number>(corners * 2).fill(0);
      if (uvs.length !== corners * 2) throw new Error('a textured surface has no texture positions');
      const positions = new Array<number>(local.length);
      for (let i = 0; i < local.length; i += 3) { const q = applyMatrix(world, [local[i], local[i + 1], local[i + 2]]); for (let k = 0; k < 3; k++) positions[i + k] = q[k]; }
      // Studio measures the turned box of each surface, not its turned corners, so the fit must too.
      const placed = cornersOf(boxOf(local)).flatMap(c => applyMatrix(world, c));
      if (![placed, positions, uvs].every(list => list.every(Number.isFinite))) throw new Error('its numbers cannot be used');
      surfaces.push({ node: index, mesh: node.mesh, material, positions, uvs, indices, box: boxOf(placed) });
    }
    for (const child of node.children ?? []) visit(child, world);
  };
  for (const root of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(root, IDENTITY);
  if (!surfaces.length) throw new Error('it holds no shape');
  return { surfaces, materials, textures, notShown: Array.from(notShown) };
}

const matches = (s: Surface, ref: PartRef) => typeof ref === 'number' ? s.mesh === ref : ref === `node:${s.node}`;

/**
 * The file's triangles about the centre of the object's box, in metres.
 * `only` keeps one part, fitted by its own extent. `without` drops the parts
 * that are objects of their own; the fit still counts them.
 */
export function fitUpload(upload: Upload, size: { width: number; height: number; depth: number }, pick: { only: PartRef } | { without: readonly PartRef[] }, materialId: (index: number) => string): MeshFile {
  const measured = 'only' in pick ? upload.surfaces.filter(s => matches(s, pick.only)) : upload.surfaces;
  const drawn = 'only' in pick ? measured : measured.filter(s => !pick.without.some(ref => matches(s, ref)));
  if (!measured.length) throw new Error('its part is no longer in the file');
  const { min, max } = boxOf(measured.flatMap(s => [...s.box.min, ...s.box.max])), extent = max.map((v, k) => v - min[k]);
  if (Math.min(...extent) <= 0) throw new Error('it has no thickness in one direction');
  const scale = Math.min(size.width / extent[0], size.height / extent[1], size.depth / extent[2]);
  const lift = [0, (extent[1] * scale - size.height) / 2, 0], centre = min.map((v, k) => (v + max[k]) / 2);
  const out: Required<MeshFile> = { positions: [], uvs: [], indices: [], faceMaterials: [] };
  for (const s of drawn) {
    const first = out.positions.length / 3, id = materialId(s.material);
    s.positions.forEach((v, i) => { out.positions.push((v - centre[i % 3]) * scale + lift[i % 3]); });
    for (const v of s.uvs) out.uvs.push(v);
    s.indices.forEach((v, i) => { out.indices.push(v + first); if (i % 3 === 0) out.faceMaterials.push(id); });
  }
  return out;
}
