/** Original deterministic format fixtures, not provider generation evidence. */
import { gzipSync } from "fflate";
import { packGlb } from "../../services/export/glb";
export function providerGlb(name = "Mock triangle") {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  return packGlb(
    {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, name }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      buffers: [{ byteLength: positions.byteLength }],
      bufferViews: [{ buffer: 0, byteLength: positions.byteLength }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          min: [0, 0, 0],
          max: [1, 1, 0],
        },
      ],
    },
    new Uint8Array(positions.buffer),
  );
}
export function providerSpz(points = 1) {
  const raw = new Uint8Array(16 + 19 * points),
    view = new DataView(raw.buffer);
  view.setUint32(0, 0x5053474e, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, points, true);
  raw[13] = 12;
  // Fixtures are compared with stored bytes after async jobs/reopening. Do not
  // let gzip's default wall-clock mtime change their identity between calls.
  return gzipSync(raw, { mtime: 0 });
}
