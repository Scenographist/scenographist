/**
 * #391 F5 reference still: groups 5–7 of the S07 native-engine checklist (41–70).
 * Run: node --import tsx --test native/render/*.test.ts
 * Fixture results only: CPU reference renderer, a compiled take of an authored scene, and a local adapter for the release gate.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { cp, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { canonicalJson } from './canonical';
import { COLOR_CONFIG_DIGEST, displayByte, srgbDecode } from './color';
import { engineDigest, RENDER_ROOT, RENDERER } from './engine';
import { dot, mulVec, normalize, rotationXYZ, sub, type Vec3 } from './math';
import { inspectPng } from './png';
import { PROFILES, ProfileError, resolveProfile } from './profiles';
import { projectPoint, RENDER_DEFAULTS } from './raster';
import { LocalReleaseGate } from './release';
import { lightParams, resolveScene } from './scene';
import { renderStill, verifyStill, type StillResult } from './still';
import { readTake, TakeError } from './take-manifest';
import { chartPoint, COLOURS, frozenFixture, KEY_LIGHT, OPENING, PATCHES, REVISION, tampered, type FrozenOptions } from './testing/fixture';

const ENGINE = 'test-engine';
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const EXHIBIT = 0.7;
const albedo = (hex: string) => [1, 3, 5].map(i => srgbDecode(parseInt(hex.slice(i, i + 2), 16) / 255));
const render = async (o: FrozenOptions = {}, req: Partial<Parameters<typeof renderStill>[1]> = {}) => {
  const t = await frozenFixture(o);
  return { t, r: renderStill(t.bundle, { takeDigest: t.digest, cameraId: 'cam-1', profile: 'preview', seed: 7, ...req }, ENGINE) };
};
/** Instance id under a world point, using the renderer's own ID pass. */
const idAt = (r: StillResult, p: Vec3) => {
  const q = projectPoint(r.camera, r.metadata.width, r.metadata.height, p);
  assert.ok(q, `point ${p} is behind the camera`);
  const [x, y] = [Math.floor(q[0]), Math.floor(q[1])];
  assert.ok(x >= 0 && y >= 0 && x < r.metadata.width && y < r.metadata.height, `point ${p} projects outside the frame (${x}, ${y})`);
  const i = r.raster.ids[y * r.metadata.width + x];
  return i < 0 ? null : r.scene.instances[i].id;
};
const pixelAt = (rgb: Uint8Array, width: number, x: number, y: number) => Array.from(rgb.subarray((y * width + x) * 3, (y * width + x) * 3 + 3));
const takeErr = (code: string, assetId?: string) => (e: unknown) => e instanceof TakeError && e.code === code && (assetId === undefined || e.assetId === assetId);
describe('41–50 Frozen still inputs', () => {
  it('41: reads a compiled take by the digest of its file, and names the frozen take it came from', async () => {
    const t = await frozenFixture(), v = readTake(t.bundle, t.digest);
    assert.deepEqual([v.digest, v.frozenTakeDigest], [t.digest, t.frozenTakeDigest]);
    assert.notEqual(t.digest, t.frozenTakeDigest);
    assert.throws(() => readTake(t.bundle, t.frozenTakeDigest), takeErr('digest'));
    assert.throws(() => readTake(Buffer.from('{"manifest":{},"files":{}}'), t.digest), takeErr('digest'), 'no other format is read');
  });
  it('42: binds the camera to its frozen revision and refuses a different one', async () => {
    const { r, t } = await render({}, { cameraRevision: REVISION.A });
    assert.deepEqual(r.metadata.camera, { id: 'cam-1', revision: REVISION.A });
    assert.throws(() => renderStill(t.bundle, { takeDigest: t.digest, cameraId: 'cam-1', cameraRevision: 2, profile: 'preview', seed: 7 }, ENGINE), takeErr('camera', 'cam-1'));
    assert.throws(() => renderStill(t.bundle, { takeDigest: t.digest, cameraId: 'cam-9', profile: 'preview', seed: 7 }, ENGINE), takeErr('camera', 'cam-9'));
  });
  it('43: places objects in SOURCE_FRAME, a child where it was saved, and refuses another frame', async () => {
    const { r, t } = await render();
    // exhibit-1 belongs to the stand, and its saved place is its own: the middle is at (0, 1.25, -1.2) m.
    assert.equal(idAt(r, [0, 1.25, -1.2 + EXHIBIT / 2]), 'exhibit-1');
    const other = tampered(t.bundle, b => { b.compiled.frame = { ...b.compiled.frame, upAxis: 'Z' }; });
    assert.throws(() => readTake(other.bundle, other.resealed), takeErr('frame'));
  });
  it('44: sizes are metres: a 0.7 m exhibit is 0.7 m high', async () => {
    const t = await frozenFixture(), scene = resolveScene(readTake(t.bundle, t.digest)), index = scene.instances.findIndex(i => i.id === 'exhibit-2');
    const ys = scene.triangles.filter(tr => tr.instance === index).flatMap(tr => tr.p.map(p => p[1]));
    assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - EXHIBIT) < 1e-9);
  });
  it('45: lists every material with its revision, and refuses a model whose texture changed', async () => {
    const { r, t } = await render(), ids = r.metadata.materials.map(m => m.id);
    assert.ok(Object.keys(COLOURS).every(id => ids.includes(id)) && r.metadata.materials.every(m => m.version === REVISION.A));
    const chart = JSON.parse(Buffer.from(JSON.parse(Buffer.from(t.bundle).toString()).compiled, 'base64').toString()).scene.files[0].sha256 as string;
    assert.ok(ids.includes(`${chart}#0`), 'the model brings its own');
    const swapped = tampered(t.bundle, b => { const x = Buffer.from(b.files[chart], 'base64'); x[x.length - 20] ^= 1; b.files[chart] = x.toString('base64'); });
    assert.throws(() => readTake(swapped.bundle, swapped.resealed), takeErr('file', chart));
    const relabelled = tampered(t.bundle, b => { b.compiled.scene.files[0].textures[0].sha256 = '0'.repeat(64); });
    assert.throws(() => readTake(relabelled.bundle, relabelled.resealed), takeErr('file', chart));
  });
  it('46: translates frozen lights into renderer parameters with their revision', async () => {
    const { r, t } = await render(), l = lightParams(readTake(t.bundle, t.digest).manifest.lights[0]);
    assert.deepEqual([l.id, l.revision, l.position, l.color, l.beam!.beamAngle], ['key-light', REVISION.A, KEY_LIGHT.position, [1, 1, 1], KEY_LIGHT.beamAngle]);
    assert.ok(Math.abs(l.intensityCd - KEY_LIGHT.candela.A) < 1e-9);
    const aim = normalize(sub(KEY_LIGHT.focus, KEY_LIGHT.position));
    l.beam!.direction.forEach((v, k) => assert.ok(Math.abs(v - aim[k]) < 1e-12));
    assert.deepEqual(r.metadata.lights, [{ id: 'key-light', revision: REVISION.A }]);
  });
  it('47: refuses a missing required file before rendering and names it', async () => {
    const t = await frozenFixture(), files = Object.keys(JSON.parse(Buffer.from(t.bundle).toString()).files);
    assert.equal(files.length, 2, 'the opening and the chart');
    for (const [k, file] of files.entries()) {
      const without = tampered(t.bundle, b => { delete b.files[file]; });
      assert.throws(() => readTake(without.bundle, without.resealed), (e: unknown) => takeErr('missing')(e) && [file, 'opening'].includes((e as TakeError).assetId!), `file ${k}`);
    }
  });
  it('48: rejects altered bytes and an altered scene against the take digest', async () => {
    const t = await frozenFixture();
    const flipped = tampered(t.bundle, b => { const mesh = b.compiled.definitions[0].mesh.sha256, x = Buffer.from(b.files[mesh], 'base64'); x[20] ^= 1; b.files[mesh] = x.toString('base64'); });
    assert.throws(() => readTake(flipped.bundle, flipped.resealed), takeErr('file', 'opening'));
    const moved = tampered(t.bundle, b => { b.compiled.scene.objects[0].position.x += 0.01; });
    assert.throws(() => readTake(moved.bundle, t.digest), takeErr('digest'));
  });
  it('49: an approved proxy preview is visibly distinct and labelled; unapproved proxies and final proxies are refused', async () => {
    const t = await frozenFixture({ objects: xs => xs.map(o => (o.id === 'speaker' ? { ...o, fidelity: 'proxy' } : o)) });
    const base = { takeDigest: t.digest, cameraId: 'cam-1', seed: 7 };
    assert.throws(() => renderStill(t.bundle, { ...base, profile: 'preview' }, ENGINE), (e: any) => e.code === 'proxy' && e.assetId === 'object:speaker');
    assert.throws(() => renderStill(t.bundle, { ...base, profile: 'final', approvedProxies: ['object:speaker'] }, ENGINE), (e: any) => e.code === 'proxy');
    const proxy = renderStill(t.bundle, { ...base, profile: 'preview', approvedProxies: ['object:speaker'] }, ENGINE);
    assert.deepEqual(proxy.metadata.proxies, ['speaker']);
    const exact = (await render()).r;
    // Inside the speaker silhouette the proxy shows a magenta hatch the exact render does not.
    const W = proxy.metadata.width, a = inspectPng(proxy.png).rgb, b = inspectPng(exact.png).rgb;
    let hatched = 0, total = 0;
    proxy.raster.ids.forEach((id, p) => {
      if (id < 0 || proxy.scene.instances[id].id !== 'speaker') return;
      total++;
      const [r1, g1, b1] = [a[p * 3], a[p * 3 + 1], a[p * 3 + 2]], [r0, g0, b0] = [b[p * 3], b[p * 3 + 1], b[p * 3 + 2]];
      if (r1 > r0 + 60 && b1 > b0 + 60 && g1 < r1 - 60) hatched++;
    });
    void W;
    assert.ok(total > 50 && hatched / total > 0.3, `hatched ${hatched}/${total}`);
  });
  it('50: take A stays fixed after B is made: same digest, same bytes, same pixels', async () => {
    const before = (await render()).r;
    const b = await frozenFixture({ take: 'B' }), a = await frozenFixture();
    assert.notEqual(b.digest, a.digest);
    assert.equal(a.digest, before.metadata.take.takeDigest);
    assert.equal(sha((await render()).r.png), sha(before.png));
    assert.throws(() => readTake(b.bundle, a.digest), takeErr('digest'), 'B cannot be read as A');
  });
});

describe('51–60 Reference still', () => {
  it('51, 52: preview and final are separate, bounded profiles', async () => {
    assert.deepEqual(resolveProfile({ profile: 'preview' }), { profile: 'preview', width: 320, height: 180, samples: 4 });
    assert.deepEqual(resolveProfile({ profile: 'final' }), { profile: 'final', width: 1280, height: 720, samples: 16 });
    assert.throws(() => resolveProfile({ profile: 'preview', samples: 16 }), ProfileError);
    assert.throws(() => resolveProfile({ profile: 'preview', width: 1280, height: 720 }), /exceeds the preview limit of 640/);
    assert.throws(() => resolveProfile({ profile: 'final', samples: 1 }), ProfileError);
    assert.throws(() => resolveProfile({ profile: 'draft' }), /Unknown profile/);
    assert.equal(PROFILES.final.allowApprovedProxies, false);
  });
  it('53: zero, negative, fractional and oversized resolutions are refused before the take is read', async () => {
    const garbage = Buffer.from('not a take');
    for (const [width, height] of [[0, 180], [320, 0], [-1, 180], [320.5, 180], [5000, 720], [1280, 3000]])
      assert.throws(() => renderStill(garbage, { takeDigest: 'x', cameraId: 'cam-1', profile: 'final', width, height, seed: 1 }, ENGINE), ProfileError, `${width}×${height}`);
  });
  it('54: the CPU fixture is deterministic and its landmarks are distinct', async () => {
    const a = (await render()).r, b = (await render()).r;
    assert.equal(sha(a.png), sha(b.png));
    const seen = new Set(Array.from(a.raster.ids).filter(i => i >= 0).map(i => a.scene.instances[i].id));
    assert.deepEqual([...seen].sort(), ['exhibit-1', 'exhibit-2', 'floor', 'graphic', ...['bottom', 'left', 'right', 'top'].map(side => `opening/native:opening:${side}`), 'screen', 'speaker', 'stand']);
  });
  it('55: camera framing puts each landmark where the camera model projects it, including the blue exhibit occluding the red panel', async () => {
    const r = (await render({}, { profile: 'final' })).r;
    assert.equal(idAt(r, [0, 2.3, -2.95]), 'screen');
    assert.equal(idAt(r, [2.2, 1.7, -2.89]), 'graphic');
    assert.equal(idAt(r, [3.4, 0.9, -1.95]), 'speaker');
    assert.equal(idAt(r, [0, 0.2, -0.79]), 'stand');
    // Occlusion: the ray through the exhibit's front face continues into the red panel.
    const cam = r.camera.position, front: Vec3 = [0, 1.35, -1.2 + EXHIBIT / 2], dir = normalize(sub(front, cam));
    const s = (-2.95 - cam[2]) / dir[2], hit: Vec3 = [cam[0] + dir[0] * s, cam[1] + dir[1] * s, -2.95];
    assert.ok(Math.abs(hit[0]) < 1.5 && hit[1] > 0.5 && hit[1] < 2.5, 'the panel is behind the exhibit on this ray');
    assert.equal(idAt(r, front), 'exhibit-1');
    // The panel's projected box matches the ID pass to within a pixel.
    const W = r.metadata.width, H = r.metadata.height;
    let [x0, y0, x1, y1] = [W, H, -1, -1];
    r.raster.ids.forEach((id, p) => { if (id >= 0 && r.scene.instances[id].id === 'screen') { const x = p % W, y = Math.floor(p / W); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } });
    const tl = projectPoint(r.camera, W, H, [-1.5, 2.5, -2.95])!, br = projectPoint(r.camera, W, H, [1.5, 0.5, -2.95])!;
    assert.ok(Math.abs(x0 - tl[0]) <= 1.5 && Math.abs(y0 - tl[1]) <= 1.5 && Math.abs(x1 - br[0]) <= 1.5, `screen bbox ${[x0, y0, x1, y1]} vs ${[tl[0], tl[1], br[0], br[1]]}`);
  });
  it('56: the opening rotated 90° about +Y projects along its rotated axis, with its aperture open', async () => {
    const r = (await render({}, { profile: 'final' })).r, R = rotationXYZ({ x: 0, y: 90, z: 0 }), centre: Vec3 = [-3.2, 1.0, -1];
    const local = (x: number, y: number, z = OPENING.depth / 2): Vec3 => { const p = mulVec(R, [x, y, z]); return [p[0] + centre[0], p[1] + centre[1], p[2] + centre[2]]; };
    assert.deepEqual(mulVec(R, [1, 0, 0]).map(v => Math.round(v * 1e9) / 1e9), [0, 0, -1], 'local +X maps to world -Z');
    const railY = (OPENING.apertureHeight + (OPENING.height - OPENING.apertureHeight) / 2) / 2;
    // Points along the top rail's centre line, which runs along world Z after rotation.
    for (const x of [-0.9, -0.3, 0.3, 0.9]) assert.equal(idAt(r, local(x, railY)), 'opening/native:opening:top', `rail at local x ${x}`);
    assert.ok(!idAt(r, local(0, 0))?.startsWith('opening'), 'aperture centre is open');
    // The rail's projected angle matches the rotated geometry within 1°.
    const W = r.metadata.width, H = r.metadata.height;
    const a = projectPoint(r.camera, W, H, local(-0.9, railY))!, b = projectPoint(r.camera, W, H, local(0.9, railY))!;
    const unrotated = (x: number): Vec3 => [centre[0] + x, centre[1] + railY, centre[2] + OPENING.depth / 2];
    const ua = projectPoint(r.camera, W, H, unrotated(-0.9))!, ub = projectPoint(r.camera, W, H, unrotated(0.9))!;
    const angle = (p: number[], q: number[]) => (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI;
    // Rotated, the rail recedes along Z and projects at ~8.6° here; unrotated it would run along X at 0°.
    assert.ok(Math.abs(angle(ua, ub)) < 0.5 && Math.abs(angle(a, b)) > 7 && Math.abs(angle(a, b)) < 10, `rail angle ${angle(a, b).toFixed(2)}° vs unrotated ${angle(ua, ub).toFixed(2)}°`);
    let along = 0;
    for (let k = 0; k <= 20; k++) { const x = a[0] + ((b[0] - a[0]) * k) / 20, y = a[1] + ((b[1] - a[1]) * k) / 20, id = r.raster.ids[Math.floor(y) * W + Math.floor(x)]; if (id >= 0 && r.scene.instances[id].id === 'opening/native:opening:top') along++; }
    assert.ok(along >= 20, `${along}/21 samples on the projected rail are the opening`);
  });
  it('57: colour patches match their declared values within the documented tolerance', async () => {
    const r = (await render({}, { profile: 'final' })).r, rgb = inspectPng(r.png).rgb, W = r.metadata.width;
    // Unlit patches: tolerance ±1 code value (one encode/decode rounding).
    for (const p of PATCHES) {
      const world: Vec3 = chartPoint(p.uv);
      const q = projectPoint(r.camera, W, r.metadata.height, world)!;
      const got = pixelAt(rgb, W, Math.floor(q[0]), Math.floor(q[1]));
      got.forEach((v, c) => assert.ok(Math.abs(v - p.srgb[c]) <= 1, `${p.name} channel ${c}: ${v} vs ${p.srgb[c]}`));
    }
    // Lit red panel: Lambert with the frozen light, tolerance ±2 code values.
    const P: Vec3 = [-1, 2.2, -2.95], q = projectPoint(r.camera, W, r.metadata.height, P)!, light = r.scene.lights[0];
    const L = sub(light.position, P), e = (light.intensityCd * dot([0, 0, 1], normalize(L))) / dot(L, L) / Math.PI;
    const expected = albedo(COLOURS.red).map(a => displayByte(a * (RENDER_DEFAULTS.ambient + e)));
    pixelAt(rgb, W, Math.floor(q[0]), Math.floor(q[1])).forEach((v, c) => assert.ok(Math.abs(v - expected[c]) <= 2, `panel channel ${c}: ${v} vs ${expected[c]}`));
    assert.ok(Math.abs(srgbDecode(displayByte(0.5) / 255) - 0.5) < 0.005);
  });
  it('58: a light change in B affects B only; unlit patches stay identical', async () => {
    const a1 = (await render()).r, b = (await render({ take: 'B' })).r, a2 = (await render()).r;
    assert.equal(sha(a1.png), sha(a2.png));
    assert.deepEqual(b.metadata.lights, [{ id: 'key-light', revision: REVISION.B }]);
    const W = a1.metadata.width, pa = inspectPng(a1.png).rgb, pb = inspectPng(b.png).rgb;
    const at = (r: StillResult, rgb: Uint8Array, p: Vec3) => { const q = projectPoint(r.camera, W, r.metadata.height, p)!; return pixelAt(rgb, W, Math.floor(q[0]), Math.floor(q[1])); };
    assert.ok(at(b, pb, [-1, 2.2, -2.95])[0] > at(a1, pa, [-1, 2.2, -2.95])[0] + 10, 'lit panel brighter under the revised light');
    assert.deepEqual(at(b, pb, [1.9, 1.85, -2.89]), at(a1, pa, [1.9, 1.85, -2.89]), 'unlit patch unchanged');
  });
  it('59: an independent decoder (Pillow) reads the preview at its declared dimensions', async t => {
    const r = (await render()).r, dir = path.join(os.tmpdir(), `still-${process.pid}.png`);
    writeFileSync(dir, r.png);
    const py = spawnSync('python3', ['-I', '-c', 'import sys,json\nfrom PIL import Image\nim=Image.open(sys.argv[1]);im.load();print(json.dumps({"size":im.size,"mode":im.mode,"px":im.getpixel((160,90))}))', dir], { encoding: 'utf8' });
    if (py.status !== 0) { t.skip(`Pillow unavailable: ${py.stderr.trim().split('\n').pop()}`); return; }
    const out = JSON.parse(py.stdout);
    assert.deepEqual(out.size, [320, 180]);
    assert.equal(out.mode, 'RGB');
    assert.deepEqual(out.px, pixelAt(inspectPng(r.png).rgb, 320, 160, 90));
  });
  it('60: a final still is complete and not blank; truncated or blank output is caught', async () => {
    const r = (await render({}, { profile: 'final' })).r;
    assert.deepEqual(verifyStill(r.png, r.metadata), []);
    assert.match(verifyStill(r.png.subarray(0, r.png.length - 20), r.metadata)[0], /truncated|does not decode/i);
    const blank = (await render({ noOpening: true, objects: () => [] }, { profile: 'final' })).r;
    assert.ok(verifyStill(blank.png, blank.metadata).some(p => /blank/.test(p)));
  });
});

describe('61–70 Still output and provenance', () => {
  it('61: records renderer version and an engine digest that tracks the installed source', async () => {
    const real = await engineDigest(), t = await frozenFixture();
    assert.match(real, /^[0-9a-f]{64}$/);
    const r = renderStill(t.bundle, { takeDigest: t.digest, cameraId: 'cam-1', profile: 'preview', seed: 7 }, real);
    assert.deepEqual(r.metadata.renderer, { name: RENDERER.name, version: RENDERER.version, engineDigest: real });
    const copy = await mkdtemp(path.join(os.tmpdir(), 'engine-'));
    await cp(RENDER_ROOT, copy, { recursive: true });
    assert.equal(await engineDigest(copy), real);
    await writeFile(path.join(copy, 'raster.ts'), '// changed\n', { flag: 'a' });
    assert.notEqual(await engineDigest(copy), real);
  });
  it('62: stores actual dimensions and elapsed time per phase', async () => {
    const r = (await render({}, { profile: 'preview', width: 208, height: 117 })).r, info = inspectPng(r.png);
    assert.deepEqual([info.width, info.height, r.metadata.width, r.metadata.height], [208, 117, 208, 117]);
    for (const k of ['verify', 'prepare', 'raster', 'encode', 'total'] as const) assert.ok(r.metadata.elapsedMs[k] >= 0, k);
    assert.ok(r.metadata.elapsedMs.total >= r.metadata.elapsedMs.raster);
  });
  it('63: the checksum is bound to take and camera, inside the file and in metadata', async () => {
    const r = (await render()).r, info = inspectPng(r.png);
    assert.equal(info.text['scenographist:take'], `take-a ${r.metadata.take.takeDigest}`);
    assert.equal(info.text['scenographist:camera'], `cam-1@${REVISION.A}`);
    assert.equal(info.text['scenographist:color'], `sRGB/Standard ${COLOR_CONFIG_DIGEST}`);
    const other = { ...r.metadata, camera: { id: 'cam-2', revision: 1 } };
    assert.ok(verifyStill(r.png, other).some(p => /binding/.test(p)));
  });
  it('64–68: releases through the gate port; preview and final are distinct; failed verification yields no link; links are take-scoped', async () => {
    const gate = new LocalReleaseGate();
    assert.match(gate.source, /local adapter/);
    const a = await frozenFixture(), preview = (await render()).r, final = (await render({}, { profile: 'final' })).r;
    const p = await gate.release({ takeId: 'take-a', takeDigest: a.digest, image: preview.png, metadata: preview.metadata });
    const f = await gate.release({ takeId: 'take-a', takeDigest: a.digest, image: final.png, metadata: final.metadata });
    assert.ok(p.ok && f.ok);
    assert.deepEqual((await gate.outputs('take-a')).map(o => [o.kind, o.width, o.height]).sort(), [['final', 1280, 720], ['preview', 320, 180]]);
    // 66: a corrupted image, wrong metadata or wrong take never yields a link.
    const corrupt = Uint8Array.from(final.png); corrupt[corrupt.length - 30] ^= 0xff;
    for (const req of [
      { takeId: 'take-a', takeDigest: a.digest, image: corrupt, metadata: final.metadata },
      { takeId: 'take-a', takeDigest: a.digest, image: final.png, metadata: { ...final.metadata, width: 1920 } },
      { takeId: 'take-b', takeDigest: (await frozenFixture({ take: 'B' })).digest, image: final.png, metadata: final.metadata },
    ]) { const out = await gate.release(req); assert.equal(out.ok, false); }
    assert.equal(gate.refused.length, 3);
    assert.equal((await gate.outputs('take-a')).length, 2);
    // 67: open the released image from its take and decode it.
    const opened = await gate.open('take-a', (f as { link: { outputId: string } }).link.outputId);
    assert.deepEqual(inspectPng(opened.image).width, 1280);
    // 68: take B cannot resolve A's output, even knowing its id.
    await assert.rejects(gate.open('take-b', (f as { link: { outputId: string } }).link.outputId), /not released in take take-b/);
    assert.deepEqual(await gate.outputs('take-b'), []);
  });
  it('69: CPU output is labelled fixture evidence and never claims GPU acceptance', async () => {
    const r = (await render()).r;
    assert.equal(r.metadata.evidence, 'cpu-fixture');
    assert.equal(r.metadata.backend.kind, 'cpu-reference');
    assert.ok(!/gpu|vram|driver/i.test(canonicalJson(r.metadata.backend)));
  });
});
