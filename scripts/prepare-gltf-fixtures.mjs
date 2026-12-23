// Explicit maintenance command, never run by CI. Repackages licensed Khronos
// samples as self-contained GLB without changing compressed geometry/textures.
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const commit = 'e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea';
const root = new URL('../tests/fixtures/gltf/', import.meta.url);
const base = `https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/${commit}/Models/`;
const samples = [['Box', 'glTF-Draco', 'draco'], ['MeshoptCubeTest', 'glTF-Meshopt', 'meshopt'], ['AnisotropyBarnLamp', 'glTF-KTX-BasisU', 'basis'], ['ABeautifulGame', 'glTF-Binary-KTX-ETC1S-Draco', 'draco-etc1s']];
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const manifest = { repository: 'KhronosGroup/glTF-Sample-Assets', commit, samples: [] };
await mkdir(root, { recursive: true });
for (const [name, variant, output] of samples) {
  const sources = [];
  async function download(path) {
    const url = base + path;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    sources.push({ url, bytes: bytes.length, sha256: sha256(bytes) });
    return bytes;
  }
  const license = await download(`${name}/LICENSE.md`);
  await writeFile(new URL(`${output}-LICENSE.md`, root), license);
  if (output === 'draco-etc1s') {
    const glb = await download(`${name}/${variant}/${name}.glb`);
    await writeFile(new URL(`${output}.glb`, root), glb);
    manifest.samples.push({ name, variant, file: `${output}.glb`, bytes: glb.length, sha256: sha256(glb), sources });
    continue;
  }
  const doc = JSON.parse(await download(`${name}/${variant}/${name}.gltf`));
  const parts = [], offsets = [];
  let length = 0;
  function append(bytes) {
    const offset = length;
    parts.push(bytes, Buffer.alloc((4 - bytes.length % 4) % 4));
    length += bytes.length + (4 - bytes.length % 4) % 4;
    return offset;
  }
  for (const buffer of doc.buffers) {
    // Meshopt fallback buffers can intentionally have no storage URI.
    offsets.push(buffer.uri ? append(await download(`${name}/${variant}/${buffer.uri}`)) : null);
  }
  for (const view of doc.bufferViews) {
    if (offsets[view.buffer] !== null) { view.byteOffset = (view.byteOffset ?? 0) + offsets[view.buffer]; view.buffer = 0; }
    for (const ext of Object.values(view.extensions ?? {})) {
      if (ext.buffer !== undefined) { ext.byteOffset = (ext.byteOffset ?? 0) + offsets[ext.buffer]; ext.buffer = 0; }
    }
  }
  // Preserve the virtual fallback buffer indices used by EXT_meshopt.
  doc.buffers = doc.buffers.map((buffer, i) => offsets[i] === null ? buffer : { byteLength: length });
  for (const image of doc.images ?? []) {
    if (!image.uri) continue;
    const bytes = await download(`${name}/${variant}/${image.uri}`);
    image.mimeType = image.uri.endsWith('.ktx2') ? 'image/ktx2' : image.uri.endsWith('.png') ? 'image/png' : 'image/jpeg';
    image.bufferView = doc.bufferViews.length;
    doc.bufferViews.push({ buffer: 0, byteOffset: append(bytes), byteLength: bytes.length });
    delete image.uri;
  }
  doc.buffers[0].byteLength = length;
  let json = Buffer.from(JSON.stringify(doc));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const binary = Buffer.concat(parts);
  const glb = Buffer.alloc(28 + json.length + binary.length);
  glb.writeUInt32LE(0x46546c67, 0); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(json.length, 12); glb.writeUInt32LE(0x4e4f534a, 16); json.copy(glb, 20);
  glb.writeUInt32LE(binary.length, 20 + json.length); glb.writeUInt32LE(0x004e4942, 24 + json.length); binary.copy(glb, 28 + json.length);
  await writeFile(new URL(`${output}.glb`, root), glb);
  manifest.samples.push({ name, variant, file: `${output}.glb`, bytes: glb.length, sha256: sha256(glb), sources });
}
await writeFile(new URL('manifest.json', root), JSON.stringify(manifest, null, 2) + '\n');
