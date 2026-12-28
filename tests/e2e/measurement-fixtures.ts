/**
 * Deterministic fixtures for the #157 route measurements. Both are authored
 * synthetic data owned by this repository: no provider output, no captured
 * venue. Their SHA-256 digests are recorded with every measurement run.
 */
import { createHash } from 'node:crypto';
import type { SceneObjectInput } from '../../shared/scene';

export const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

const box = (id: string, over: Partial<SceneObjectInput>): SceneObjectInput => ({
  id, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'draft', asset: null, material: null, notes: null, visible: true, locked: false, ...over,
});

/** A 40 × 30 m hall: walls, a stage, three lit bars of eight fixtures, 160 seats, 12 stands, 4 towers (208 objects). */
export const VENUE_BOUNDS = { width: 40, depth: 30, height: 14 };
export function venueObjects(): SceneObjectInput[] {
  const out: SceneObjectInput[] = [
    box('wall-n', { name: 'North wall', position: { x: 0, y: 4, z: -14.9 }, size: { width: 40, height: 8, depth: 0.2 } }),
    box('wall-s', { name: 'South wall', position: { x: 0, y: 4, z: 14.9 }, size: { width: 40, height: 8, depth: 0.2 } }),
    box('wall-e', { name: 'East wall', position: { x: 19.9, y: 4, z: 0 }, size: { width: 0.2, height: 8, depth: 29.5 } }),
    box('wall-w', { name: 'West wall', position: { x: -19.9, y: 4, z: 0 }, size: { width: 0.2, height: 8, depth: 29.5 } }),
    box('stage', { name: 'Stage', position: { x: 0, y: 0.6, z: -10 }, size: { width: 12, height: 1.2, depth: 8 } }),
  ];
  let channel = 1;
  for (let b = 0; b < 3; b++) {
    const id = `lx${b + 1}`, z = -12 + b * 3;
    out.push(box(id, {
      name: `LX${b + 1}`, kind: 'lighting_position', group: 'lights', role: 'rigging',
      params: { type: 'bar', label: `LX${b + 1}`, length: 12, height: 8 },
      position: { x: 0, y: 8, z }, size: { width: 12, height: 0.1, depth: 0.1 },
    }));
    for (let f = 0; f < 8; f++, channel++)
      out.push(box(`${id}-f${f + 1}`, {
        name: `${id.toUpperCase()} unit ${f + 1}`, kind: 'fixture', group: 'lights', role: 'fixture',
        params: { type: 'profile', mode: '1ch', channel, universe: 1, address: channel, colour: '#ffffff', purpose: 'Wash', positionId: id, offset: 0.75 + f * 1.5, focus: { x: -5.25 + f * 1.5, y: 1.2, z: -10 }, beamAngle: 26 },
        position: { x: -5.25 + f * 1.5, y: 7.7, z }, size: { width: 0.3, height: 0.4, depth: 0.3 },
      }));
  }
  for (let r = 0; r < 10; r++)
    for (let s = 0; s < 16; s++)
      out.push(box(`seat-${r + 1}-${s + 1}`, {
        name: `Seat ${String.fromCharCode(65 + r)}${s + 1}`, group: 'props', role: 'seat',
        position: { x: -7.5 + s, y: 0.45, z: -3 + r * 1 }, size: { width: 0.5, height: 0.9, depth: 0.5 },
      }));
  for (let i = 0; i < 12; i++)
    out.push(box(`stand-${i + 1}`, {
      name: `Stand ${i + 1}`, role: 'stand',
      position: { x: i < 6 ? -16 : 16, y: 1.25, z: -10 + (i % 6) * 4.5 }, size: { width: 3, height: 2.5, depth: 3 },
    }));
  for (let i = 0; i < 4; i++)
    out.push(box(`tower-${i + 1}`, {
      name: `Truss tower ${i + 1}`, role: 'truss',
      position: { x: i % 2 ? 7 : -7, y: 4, z: i < 2 ? -14 : -6 }, size: { width: 0.4, height: 8, depth: 0.4 },
    }));
  return out;
}

/** The same hall with chairs added in a grid until it holds `count` objects. */
export function hallObjects(count: number): SceneObjectInput[] {
  const out = venueObjects();
  for (let i = 0; out.length < count; i++)
    out.push(box(`chair-${i + 1}`, {
      name: `Chair ${i + 1}`, group: 'props', role: 'seat',
      position: { x: -13 + (i % 40) * 0.65, y: 0.4, z: 7.5 + Math.floor(i / 40) * 0.28 }, size: { width: 0.4, height: 0.8, depth: 0.2 },
    }));
  return out;
}

/**
 * A deliberately large GLB: an n × n height-field grid, 2n² triangles with
 * 32-bit indices. n = 700 gives 980,000 triangles and about 17.7 MB, under
 * the 25 MB upload cap but far above a typical generated prop.
 */
export function largeGridGlb(n = 700) {
  const verts = (n + 1) * (n + 1);
  const positions = new Float32Array(verts * 3);
  for (let j = 0, k = 0; j <= n; j++)
    for (let i = 0; i <= n; i++, k += 3) {
      positions[k] = i / n - 0.5;
      positions[k + 1] = 0.05 * Math.sin(i / 7) * Math.cos(j / 11);
      positions[k + 2] = j / n - 0.5;
    }
  const indices = new Uint32Array(n * n * 6);
  for (let j = 0, k = 0; j < n; j++)
    for (let i = 0; i < n; i++, k += 6) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
      indices.set([a, c, b, b, c, d], k);
    }
  const pos = Buffer.from(positions.buffer), idx = Buffer.from(indices.buffer);
  const binary = Buffer.concat([pos, idx]);
  const document = {
    asset: { version: '2.0', generator: 'scenographist #157 synthetic grid' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.length }, { buffer: 0, byteOffset: pos.length, byteLength: idx.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: verts, type: 'VEC3', min: [-0.5, -0.05, -0.5], max: [0.5, 0.05, 0.5] },
      { bufferView: 1, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
  };
  let json = Buffer.from(JSON.stringify(document));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const out = Buffer.alloc(12 + 8 + json.length + 8 + binary.length);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(json.length, 12); out.writeUInt32LE(0x4e4f534a, 16); json.copy(out, 20);
  const at = 20 + json.length;
  out.writeUInt32LE(binary.length, at); out.writeUInt32LE(0x004e4942, at + 4); binary.copy(out, at + 8);
  return { bytes: out, triangles: 2 * n * n };
}

/** Named network profiles applied with CDP Network.emulateNetworkConditions (Chromium only). */
export const NETWORK_PROFILES = {
  'constrained-4g': { description: '170 ms RTT, 9 Mbit/s down, 1.5 Mbit/s up (CDP emulation)', latency: 170, downloadThroughput: (9_000_000 / 8), uploadThroughput: (1_500_000 / 8) },
  unthrottled: { description: 'loopback, no emulation', latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
} as const;
export type NetworkProfile = keyof typeof NETWORK_PROFILES;
