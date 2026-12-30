/** A closed box and the GLB container, shared by the layout writer and the MVR rig. */
export function unitCube() {
  const faces: { n: [number, number, number]; c: [number, number, number][] }[] = [
    { n: [1, 0, 0], c: [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]] },
    { n: [-1, 0, 0], c: [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]] },
    { n: [0, 1, 0], c: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
    { n: [0, -1, 0], c: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
    { n: [0, 0, 1], c: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
    { n: [0, 0, -1], c: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
  ];
  const positions = new Float32Array(72),
    normals = new Float32Array(72),
    indices = new Uint16Array(36);
  faces.forEach((f, i) => {
    f.c.forEach((p, j) => {
      positions.set(p, (i * 4 + j) * 3);
      normals.set(f.n, (i * 4 + j) * 3);
    });
    indices.set([0, 1, 2, 0, 2, 3].map((k) => i * 4 + k), i * 6);
  });
  return { positions, normals, indices };
}

export function packGlb(json: unknown, bin: Uint8Array): Uint8Array {
  const pad = (n: number) => (4 - (n % 4)) % 4;
  let text = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = pad(text.length);
  const jsonChunk = new Uint8Array(text.length + jsonPad).fill(0x20);
  jsonChunk.set(text);
  text = jsonChunk;
  const binChunk = new Uint8Array(bin.length + pad(bin.length));
  binChunk.set(bin);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonChunk.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonChunk, 20);
  const o = 20 + jsonChunk.length;
  view.setUint32(o, binChunk.length, true);
  view.setUint32(o + 4, 0x004e4942, true);
  out.set(binChunk, o + 8);
  return out;
}

/** One plain box, its size baked in: metres, Y up. */
export function boxGlb(size: { width: number; height: number; depth: number }): Uint8Array {
  const { positions, normals, indices } = unitCube(), by = [size.width, size.height, size.depth];
  const at = positions.map((v, i) => v * by[i % 3]), half = Array.from(new Float32Array(by.map((v) => v / 2)));
  const bin = new Uint8Array(at.byteLength + normals.byteLength + indices.byteLength);
  bin.set(new Uint8Array(at.buffer), 0); bin.set(new Uint8Array(normals.buffer), at.byteLength); bin.set(new Uint8Array(indices.buffer), at.byteLength * 2);
  return packGlb({
    asset: { version: "2.0", generator: "Scenographist handoff export" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: "box", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.44, 0.47, 0.46, 1], metallicFactor: 0, roughnessFactor: 0.85 } }],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: at.byteLength, target: 34962 }, { buffer: 0, byteOffset: at.byteLength, byteLength: normals.byteLength, target: 34962 }, { buffer: 0, byteOffset: at.byteLength * 2, byteLength: indices.byteLength, target: 34963 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: half.map((v) => -v), max: half }, { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" }, { bufferView: 2, componentType: 5123, count: 36, type: "SCALAR" }],
  }, bin);
}
