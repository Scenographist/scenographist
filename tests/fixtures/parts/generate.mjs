// Authored analytic tetrahedron fixtures, no provider output or third-party asset.
import { writeFileSync } from "node:fs";
const positions = [
  -0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5,
];
const indices = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
const binary = Buffer.alloc(positions.length * 4 + indices.length * 2);
positions.forEach((v, i) => binary.writeFloatLE(v, i * 4));
indices.forEach((v, i) =>
  binary.writeUInt16LE(v, positions.length * 4 + i * 2),
);
const primitive = (material) => ({
  attributes: { POSITION: 0 },
  indices: 1,
  material,
});
const base = {
  asset: {
    version: "2.0",
    generator: "Scenographist authored regression fixture",
  },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [
    {
      name: "Assembly",
      rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
      children: [1, 2],
    },
    {
      name: "Frame",
      translation: [0, 1, 0],
      scale: [2, 1, 0.5],
      children: [3, 4],
    },
    { name: "Panel", mesh: 0, translation: [2, 0, 0] },
    { name: "Panel", mesh: 0, translation: [-1, 0, 0] },
    {
      name: "Brace",
      mesh: 1,
      rotation: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)],
      translation: [1, 1, 0],
    },
  ],
  meshes: [
    { primitives: [primitive(0)] },
    { primitives: [primitive(0), primitive(1)] },
  ],
  materials: [
    {
      name: "Red",
      pbrMetallicRoughness: { baseColorFactor: [0.8, 0.1, 0.1, 1] },
    },
    {
      name: "Blue",
      pbrMetallicRoughness: { baseColorFactor: [0.1, 0.2, 0.8, 1] },
    },
  ],
  buffers: [{ byteLength: binary.length }],
  bufferViews: [
    { buffer: 0, byteOffset: 0, byteLength: positions.length * 4 },
    {
      buffer: 0,
      byteOffset: positions.length * 4,
      byteLength: indices.length * 2,
    },
  ],
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      count: 4,
      type: "VEC3",
      min: [-0.5, -0.5, -0.5],
      max: [0.5, 0.5, 0.5],
    },
    { bufferView: 1, componentType: 5123, count: 12, type: "SCALAR" },
  ],
};
const cases = [
  { name: "nested repeated nodes and multiple materials", document: base },
  {
    name: "millimetre-authored coordinates normalized by parent",
    document: {
      ...base,
      nodes: [
        { ...base.nodes[0], scale: [0.001, 0.001, 0.001] },
        ...base.nodes
          .slice(1)
          .map((n) => ({
            ...n,
            translation: n.translation?.map((v) => v * 1000),
          })),
      ],
    },
  },
  {
    name: "mirrored affine placement",
    document: {
      ...base,
      nodes: [
        {
          name: "Mirrored",
          matrix: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 2, 1, 1],
          children: [1],
        },
        { name: "Panel", mesh: 0 },
      ],
    },
  },
];
cases.push({
  name: "nested mesh ownership",
  document: {
    ...base,
    nodes: [
      { name: "Root", children: [1] },
      { name: "Parent part", mesh: 0, children: [2] },
      { name: "Child part", mesh: 1, translation: [2, 1, 0] },
    ],
  },
});
cases.push({
  name: "cancelled large parent offsets and explicit repeated-name identities",
  document: {
    ...base,
    nodes: [
      { name: "Offset", translation: [1e12, 0, 1e12], children: [1] },
      { name: "Assembly", translation: [-1e12, 0, -1e12], children: [2, 3] },
      { name: "Panel", extras: { id: "left" }, mesh: 0, translation: [-1, 1, 0] },
      { name: "Panel", extras: { id: "right" }, mesh: 1, translation: [1, 2, 0] },
    ],
  },
});
cases.push({
  name: "rotated nonuniform affine frame with mirrored child",
  document: {
    ...base,
    nodes: [
      { name: "Rotated", matrix: [0, 2, 0, 0, -1, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 1], children: [1, 2] },
      { name: "Panel", mesh: 0, translation: [-1, 0, 0] },
      { name: "Brace", mesh: 1, translation: [1, 2, 0], scale: [-1, 1, 1] },
    ],
  },
});
// Every invalid result also contains a valid mesh: silently dropping only the
// malformed node would otherwise make a partial segmentation appear successful.
const mixed = (nodes) => ({ ...base, nodes: [
  { name: "Root", children: [1, 2] }, { name: "Valid", mesh: 0 }, ...nodes,
] });
const invalid = [
  { name: "overflow-hierarchy", document: mixed([
    { name: "Overflow group", scale: [1e308, 1e308, 1e308], children: [3] },
    { name: "Invalid", mesh: 0, scale: [1e308, 1e308, 1e308] },
  ]) },
  { name: "overflow-y-only", document: mixed([
    { name: "Overflow group", scale: [1, 1e308, 1], children: [3] },
    { name: "Invalid", mesh: 0, scale: [1, 1e308, 1] },
  ]) },
  { name: "overflow-corner", document: mixed([
    { name: "Invalid", mesh: 0, scale: [1.7e308, 1, 1], translation: [1.7e308, 0, 0] },
  ]) },
  { name: "local-shear", document: mixed([
    { name: "Sheared", matrix: [
      1, 0, 0, 0,
      0.25, 1, 0, 0,
      0, 0.1, 1, 0,
      0, 0, 0, 1,
    ], mesh: 1 },
  ]) },
];
writeFileSync(
  new URL("./cases.json", import.meta.url),
  JSON.stringify(cases, null, 2) + "\n",
);
function writeGlb(c, file) {
  const json = Buffer.from(JSON.stringify(c.document)),
    padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32);
  json.copy(padded);
  const out = Buffer.alloc(12 + 8 + padded.length + 8 + binary.length);
  out.write("glTF");
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(padded.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  padded.copy(out, 20);
  const offset = 20 + padded.length;
  out.writeUInt32LE(binary.length, offset);
  out.writeUInt32LE(0x004e4942, offset + 4);
  binary.copy(out, offset + 8);
  writeFileSync(new URL(file, import.meta.url), out);
  return out;
}
for (const [i, c] of cases.entries()) writeGlb(c, `./case-${i}.glb`);
for (const c of invalid) c.glbBase64 = writeGlb(c, `./invalid-${c.name}.glb`).toString("base64");
// Inline exact bytes make these same real BIN-bearing fixtures available in
// the Workers test runtime, whose virtual filesystem cannot read repo files.
writeFileSync(new URL("./invalid-cases.json", import.meta.url), JSON.stringify(invalid, null, 2) + "\n");
