import { canonicalNativeJson, compileNativeRecipe, nativeDigest, type Vec3 } from './recipe';
import { meshBounds } from './production';

// Four vertices per face preserve hard normals and independent texture seams.
const faces: { n: Vec3; c: Vec3[] }[] = [
  { n: [1,0,0], c: [[.5,-.5,.5],[.5,-.5,-.5],[.5,.5,-.5],[.5,.5,.5]] },
  { n: [-1,0,0], c: [[-.5,-.5,-.5],[-.5,-.5,.5],[-.5,.5,.5],[-.5,.5,-.5]] },
  { n: [0,1,0], c: [[-.5,.5,.5],[.5,.5,.5],[.5,.5,-.5],[-.5,.5,-.5]] },
  { n: [0,-1,0], c: [[-.5,-.5,-.5],[.5,-.5,-.5],[.5,-.5,.5],[-.5,-.5,.5]] },
  { n: [0,0,1], c: [[-.5,-.5,.5],[.5,-.5,.5],[.5,.5,.5],[-.5,.5,.5]] },
  { n: [0,0,-1], c: [[.5,-.5,-.5],[-.5,-.5,-.5],[-.5,.5,-.5],[.5,.5,-.5]] },
];
function pack(json: unknown, payload: Uint8Array) {
  const text = new TextEncoder().encode(canonicalNativeJson(json));
  const padded = (n: number) => Math.ceil(n / 4) * 4;
  const out = new Uint8Array(28 + padded(text.length) + padded(payload.length));
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true); v.setUint32(4, 2, true); v.setUint32(8, out.length, true);
  v.setUint32(12, padded(text.length), true); v.setUint32(16, 0x4e4f534a, true);
  out.fill(32, 20, 20 + padded(text.length)); out.set(text, 20);
  const offset = 20 + padded(text.length);
  v.setUint32(offset, padded(payload.length), true); v.setUint32(offset + 4, 0x004e4942, true);
  out.set(payload, offset + 8); return out;
}

/** Indexed geometry with actual metric vertices, normals, UVs and stable IDs.
 * The existing layout/proxy GLB writer and its historical bytes are unchanged.
 */
export function writeNativeGlb(raw: unknown) {
  const compiled = compileNativeRecipe(raw);
  const chunks: Uint8Array[] = [];
  const views: object[] = [], accessors: object[] = [];
  let byteLength = 0;
  const buffer = (data: Float32Array | Uint16Array | Uint32Array, target: number, type: string, count: number, bounds?: {min: number[]; max: number[]}) => {
    const view = views.length, accessor = accessors.length;
    // 16-bit indices can end between 4-byte steps; the next numbers must not start there.
    if (byteLength % 4) { chunks.push(new Uint8Array(4 - byteLength % 4)); byteLength += 4 - byteLength % 4; }
    views.push({ buffer: 0, byteOffset: byteLength, byteLength: data.byteLength, target });
    chunks.push(new Uint8Array(data.buffer)); byteLength += data.byteLength;
    accessors.push({ bufferView: view, componentType: data instanceof Float32Array ? 5126 : data instanceof Uint32Array ? 5125 : 5123, type, count, ...bounds });
    return accessor;
  };
  const meshes = compiled.features.map((f, index) => {
    const shape = compiled.meshes?.[index].mesh;
    if (shape) {
      const positions = new Float32Array(shape.positions.map((v, i) => v - f.center[i % 3])), n = positions.length / 3;
      return { name: f.name, primitives: [{ attributes: {
        POSITION: buffer(positions, 34962, 'VEC3', n, meshBounds({ positions: Array.from(positions) })),
        NORMAL: buffer(new Float32Array(shape.normals), 34962, 'VEC3', n), TEXCOORD_0: buffer(new Float32Array(shape.uvs), 34962, 'VEC2', n),
      }, indices: buffer(n > 65535 ? new Uint32Array(shape.indices) : new Uint16Array(shape.indices), 34963, 'SCALAR', shape.indices.length), material: index }] };
    }
    const positions = new Float32Array(72), normals = new Float32Array(72), uv = new Float32Array(48), indices = new Uint16Array(36);
    faces.forEach((face, i) => {
      face.c.forEach((p, j) => {
        positions.set(p.map((v, k) => v * f.size[k]), (i * 4 + j) * 3);
        normals.set(face.n, (i * 4 + j) * 3);
        uv.set([[0,0],[1,0],[1,1],[0,1]][j], (i * 4 + j) * 2);
      });
      indices.set([0,1,2,0,2,3].map(v => i * 4 + v), i * 6);
    });
    const min = [0,1,2].map(k => Math.min(...Array.from(positions).filter((_, i) => i % 3 === k)));
    const max = [0,1,2].map(k => Math.max(...Array.from(positions).filter((_, i) => i % 3 === k)));
    return { name: f.name, primitives: [{ attributes: {
      POSITION: buffer(positions, 34962, 'VEC3', 24, {min, max}),
      NORMAL: buffer(normals, 34962, 'VEC3', 24), TEXCOORD_0: buffer(uv, 34962, 'VEC2', 24),
    }, indices: buffer(indices, 34963, 'SCALAR', 36), material: index }] };
  });
  const payload = new Uint8Array(byteLength); let offset = 0;
  chunks.forEach(c => { payload.set(c, offset); offset += c.length; });
  const json = {
    asset: { version: '2.0', generator: compiled.evaluator }, scene: 0,
    scenes: [{ name: compiled.recipe.name, nodes: [0] }],
    nodes: [{name: compiled.recipe.name, children: compiled.features.map((_, i) => i + 1), extras: {id: `native:${compiled.recipe.id}`}},
      ...compiled.features.map((f, i) => ({name: f.name, mesh: i, translation: f.center,
        extras: {id: f.id, featureId: f.id, parentFeatureId: f.parentFeatureId, materialSlotId: f.materialSlotId}}))],
    meshes, materials: compiled.features.map(f => ({ name: f.materialSlotId,
      extras: {materialSlotId: f.materialSlotId}, pbrMetallicRoughness: {baseColorFactor: [.6,.6,.6,1], metallicFactor: 0, roughnessFactor: .8} })),
    buffers: [{byteLength}], bufferViews: views, accessors,
    extras: {units: 'm', upAxis: 'Y', handedness: 'right', recipeId: compiled.recipe.id,
      sourceRevision: compiled.recipe.revision, provenance: compiled.provenance, fidelity: compiled.fidelity},
  };
  return { ...compiled, bytes: pack(json, payload) };
}

/** Two digests pin separately stored editable source and derived display bytes.
 * This is a producer record, not an asset-release or frozen-take receipt.
 */
export async function nativeArtifacts(raw: unknown) {
  const result = writeNativeGlb(raw);
  const recipeBytes = new TextEncoder().encode(canonicalNativeJson(result.recipe));
  return { ...result, recipeBytes, recipeSha256: await nativeDigest(recipeBytes), meshSha256: await nativeDigest(result.bytes) };
}
