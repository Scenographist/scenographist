import * as THREE from "three";
/** Original MIT test fixture: two material partitions, shared meshes, three GPU
 * instances and nested mirrored/non-uniform transforms. No provider claims. */
export function lodRigGlb() {
  const sphere = new THREE.SphereGeometry(1, 32, 16),
    chunks: Buffer[] = [],
    views: any[] = [],
    accessors: any[] = [];
  let offset = 0;
  const attribute = (
    array: ArrayBufferView,
    type: string,
    count: number,
    componentType = 5126,
    extra = {},
  ) => {
    const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length });
    chunks.push(bytes);
    offset += bytes.length;
    const pad = Buffer.alloc((4 - (offset % 4)) % 4);
    chunks.push(pad);
    offset += pad.length;
    accessors.push({
      bufferView: views.length - 1,
      componentType,
      type,
      count,
      ...extra,
    });
    return accessors.length - 1;
  };
  const position = attribute(
    sphere.attributes.position.array,
    "VEC3",
    sphere.attributes.position.count,
    5126,
    { min: [-1, -1, -1], max: [1, 1, 1] },
  );
  const normal = attribute(
    sphere.attributes.normal.array,
    "VEC3",
    sphere.attributes.normal.count,
  );
  const uv = attribute(
    sphere.attributes.uv.array,
    "VEC2",
    sphere.attributes.uv.count,
  );
  const half = sphere.index!.count / 2,
    index = new Uint16Array(sphere.index!.array);
  const indices = [
    attribute(index.slice(0, half), "SCALAR", half, 5123),
    attribute(index.slice(half), "SCALAR", half, 5123),
  ];
  const translations = attribute(
    new Float32Array([-2.5, 0, 0, 0, 0, 0, 2.5, 0, 0]),
    "VEC3",
    3,
  );
  const doc = {
    asset: {
      version: "2.0",
      copyright: "Scenographist original test fixture, MIT",
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      {
        name: "Rig",
        translation: [0.1, 0.2, 0.3],
        rotation: [0, Math.sin(0.2), 0, Math.cos(0.2)],
        children: [1, 2],
      },
      { name: "Mirrored nest", scale: [-1, 1.2, 0.8], children: [3] },
      {
        name: "Single shared mesh",
        mesh: 0,
        translation: [0, 2.5, 0],
        rotation: [Math.sin(0.15), 0, 0, Math.cos(0.15)],
      },
      {
        name: "Three instances",
        mesh: 0,
        extensions: {
          EXT_mesh_gpu_instancing: {
            attributes: { TRANSLATION: translations },
          },
        },
      },
    ],
    meshes: [
      {
        primitives: indices.map((indices, material) => ({
          attributes: { POSITION: position, NORMAL: normal, TEXCOORD_0: uv },
          indices,
          material,
        })),
      },
    ],
    materials: [
      {
        name: "Owner red",
        pbrMetallicRoughness: {
          baseColorFactor: [0.8, 0.1, 0.1, 1],
          metallicFactor: 0.1,
          roughnessFactor: 0.35,
        },
      },
      {
        name: "Owner blue",
        pbrMetallicRoughness: {
          baseColorFactor: [0.1, 0.2, 0.8, 1],
          metallicFactor: 0.7,
          roughnessFactor: 0.6,
        },
      },
    ],
    extensionsUsed: ["EXT_mesh_gpu_instancing"],
    extensionsRequired: ["EXT_mesh_gpu_instancing"],
    buffers: [{ byteLength: offset }],
    bufferViews: views,
    accessors,
  };
  const raw = Buffer.from(JSON.stringify(doc)),
    json = Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4, 32)]),
    bin = Buffer.concat(chunks);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + json.length + bin.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  const binaryHeader = Buffer.alloc(8);
  binaryHeader.writeUInt32LE(bin.length, 0);
  binaryHeader.writeUInt32LE(0x004e4942, 4);
  const triangles = (sphere.index!.count / 3) * 4;
  sphere.dispose();
  return { bytes: Buffer.concat([header, json, binaryHeader, bin]), triangles };
}
