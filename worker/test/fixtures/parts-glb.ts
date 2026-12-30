/** A GLB with only a JSON chunk: nodes, meshes and POSITION accessors with min/max. */
export function makeGlb(parts: { name: string; min: number[]; max: number[]; t?: number[] }[], root = "Chair") {
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: root, children: parts.map((_, i) => i + 1) },
      ...parts.map((p, i) => ({ name: p.name, mesh: i, ...(p.t ? { translation: p.t } : {}) })),
    ],
    meshes: parts.map((p) => ({ name: `${p.name}-mesh`, primitives: [{ attributes: { POSITION: 0 } }] })).map((m, i) => ({
      ...m,
      primitives: [{ attributes: { POSITION: i } }],
    })),
    accessors: parts.map((p) => ({ componentType: 5126, count: 8, type: "VEC3", min: p.min, max: p.max })),
  };
  let text = JSON.stringify(gltf);
  while (text.length % 4) text += " ";
  const body = new TextEncoder().encode(text);
  const out = new Uint8Array(20 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, body.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(body, 20);
  return out;
}
