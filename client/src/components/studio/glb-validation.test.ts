import { expect, it } from 'vitest';
import { validateGlb } from './glb-validation';

function glb(document: unknown = { asset: { version: '2.0' } }) {
  const text = JSON.stringify(document), bytes = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4));
  const data = new ArrayBuffer(20 + bytes.length), view = new DataView(data);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, data.byteLength, true);
  view.setUint32(12, bytes.length, true); view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(data, 20).set(bytes);
  return data;
}
it('accepts GLB 2 with embedded data resources and optional virtual meshopt buffers', () => {
  expect(validateGlb(glb({ asset: { version: '2.0' }, buffers: [{ byteLength: 128 }], images: [{ uri: 'data:image/png;base64,AA==' }] })).asset.version).toBe('2.0');
});
it.each([
  ['empty', () => new ArrayBuffer(0)],
  ['OBJ with GLB extension', () => new TextEncoder().encode('v 0 0 0\nf 1 2 3\n').buffer],
  ['version', () => { const b = glb(); new DataView(b).setUint32(4, 1, true); return b; }],
  ['length', () => { const b = glb(); new DataView(b).setUint32(8, b.byteLength + 4, true); return b; }],
  ['truncated chunk', () => { const b = glb(); new DataView(b).setUint32(12, 999_999, true); return b; }],
  ['wrong chunk type', () => { const b = glb(); new DataView(b).setUint32(16, 0x004e4942, true); return b; }],
  ['invalid JSON', () => { const b = glb(); new Uint8Array(b)[20] = 0; return b; }],
  ['bad asset', () => glb({ asset: { version: '1.0' } })],
  ['external texture', () => glb({ asset: { version: '2.0' }, images: [{ uri: 'https://example.test/track.png' }] })],
  ['relative buffer', () => glb({ asset: { version: '2.0' }, buffers: [{ uri: 'model.bin' }] })],
] as const)('rejects %s before decoder execution', (_name, build) => {
  expect(() => validateGlb(build() as ArrayBuffer)).toThrow();
});
