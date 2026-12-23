import * as THREE from 'three';
/** Real GLB fixture with a measured unit cube (no remote provider). */
export function cubeGlb() {
  const cube = new THREE.BoxGeometry(1, 1, 1);
  const positions = Buffer.from(cube.attributes.position.array.buffer);
  const indices = Buffer.from(cube.index!.array.buffer);
  const binary = Buffer.concat([positions, indices]);
  const document = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.length }, { buffer: 0, byteOffset: positions.length, byteLength: indices.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: cube.attributes.position.count, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5123, count: cube.index!.count, type: 'SCALAR' },
    ],
  };
  let json = Buffer.from(JSON.stringify(document));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const result = Buffer.alloc(12 + 8 + json.length + 8 + binary.length);
  result.writeUInt32LE(0x46546c67, 0); result.writeUInt32LE(2, 4); result.writeUInt32LE(result.length, 8);
  result.writeUInt32LE(json.length, 12); result.writeUInt32LE(0x4e4f534a, 16); json.copy(result, 20);
  const offset = 20 + json.length;
  result.writeUInt32LE(binary.length, offset); result.writeUInt32LE(0x004e4942, offset + 4); binary.copy(result, offset + 8);
  cube.dispose();
  return result;
}

