/**
 * #392 H2 frame recovery, delivery and receiving evidence: groups 9–10 of the
 * S07 checklist (81–100). One 24-frame sequence is rendered in `before`.
 * The local receiver is ffmpeg/ffprobe (a decoder, not a film workflow), so
 * these are fixture results; the named film receiver run is owed under #148.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { displayByte, srgbDecode } from './color';
import { readExr } from './exr';
import type { FrameMeta } from './frame';
import { decodeReview, displayFramesFromMasters, encodeReview, probeReview, toolVersion } from './review';
import { manifestDigestOf, renderSequence, sequenceManifest, type SequenceManifest, type SequenceRun } from './sequence';
import { LocalShotPublications, MockSettlement, settleOnce } from './settlement';
import { planDigest, ShotError } from './shot';
import { readTake, TakeError, encodeBundle, manifestDigest } from './take-manifest';
import { HDR_BEACON, PATCHES } from './testing/fixture';
import { projectPoint } from './raster';
import { cameraOf } from './still';
import { h2Plan, s12TransitionPlan } from './testing/shot-plan';

const ENGINE = 'engine-a';
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const FFMPEG = toolVersion('ffmpeg'), FFPROBE = toolVersion('ffprobe');
const needsFfmpeg = { skip: FFMPEG && FFPROBE ? false : 'ffmpeg/ffprobe not installed: review and receiver checks not run' } as const;
const meanAbs = (a: Uint8Array, b: Uint8Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
const px = (rgb: Uint8Array, w: number, x: number, y: number) => Array.from(rgb.subarray((y * w + x) * 3, (y * w + x) * 3 + 3));

const { take: takeFile, plan } = h2Plan(ENGINE);
const take = readTake(takeFile.bundle, takeFile.digest);
let dir = '', first: SequenceRun, second: SequenceRun, before12: Map<number, string>, after: Map<number, string>, cleanFrame12 = '';
let manifest: SequenceManifest, masters: Uint8Array[] = [], display: ReturnType<typeof displayFramesFromMasters> = [], decoded: Uint8Array[] = [], reviewFile = '';
const digests = async () => new Map(await Promise.all((await readdir(path.join(dir, 'frames'))).filter(f => f.endsWith('.exr')).map(async f => [Number(f.split('.')[1]), sha(await readFile(path.join(dir, 'frames', f)))] as [number, string])));

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'shot-'));
  first = await renderSequence(dir, take, plan, ENGINE, { interrupt: i => (i === 12 ? 'truncate' : undefined) });
  before12 = await digests();
  second = await renderSequence(dir, take, plan, ENGINE);
  after = await digests();
  cleanFrame12 = sha((await import('./frame')).renderFrame(take, plan, 12, ENGINE).exr);
  masters = await Promise.all(second.frames.sort((a, b) => a.index - b.index).map(f => readFile(path.join(dir, 'frames', f.file))));
  display = displayFramesFromMasters(masters);
  if (!needsFfmpeg.skip) {
    reviewFile = path.join(dir, `${plan.shotId}.review.mp4`);
    encodeReview(display, plan.rate, reviewFile);
    decoded = decodeReview(reviewFile, plan.render.width, plan.render.height);
    const bytes = await readFile(reviewFile);
    manifest = sequenceManifest(plan, second.frames, { file: path.basename(reviewFile), mediaType: 'video/mp4', codec: 'h264', silent: true, bytes: bytes.length, sha256: sha(bytes) });
  } else manifest = sequenceManifest(plan, second.frames);
  await writeFile(path.join(dir, 'sequence.json'), JSON.stringify(manifest, null, 2));
});

describe('81–90 Frame recovery and delivery', () => {
  it('81: stable frame ids and file names', async () => {
    assert.deepEqual(manifest.sequence.slice(11, 13).map(f => [f.frameId, f.file]), [['h2-crossing.f00011', 'h2-crossing.00011.exr'], ['h2-crossing.f00012', 'h2-crossing.00012.exr']]);
    const files = (await readdir(path.join(dir, 'frames'))).filter(f => f.endsWith('.exr')).sort();
    assert.deepEqual(files, manifest.sequence.map(f => f.file));
  });
  it('82: the ordered sequence manifest records frame time, take, plan and checksum', () => {
    assert.equal(manifest.frames.count, 24);
    assert.equal(manifest.durationSeconds, '24/24');
    assert.equal(manifest.planDigest, planDigest(plan));
    assert.equal(manifest.take.takeDigest, take.digest);
    assert.deepEqual(manifest.sequence.map(f => f.index), Array.from({ length: 24 }, (_, i) => i));
    assert.equal(manifest.sequence[12].timeSeconds, '12/24');
    for (const f of manifest.sequence) assert.equal(f.sha256, after.get(f.index));
    assert.throws(() => sequenceManifest(plan, second.frames.slice(1)), /exactly once/);
    assert.throws(() => sequenceManifest(plan, [...second.frames.slice(0, 23), second.frames[0]]), /exactly once/);
  });
  it('83: the working image sequence is kept beside the review file', { ...needsFfmpeg }, async () => {
    const top = await readdir(dir);
    assert.ok(top.includes('frames') && top.includes(path.basename(reviewFile)) && top.includes('sequence.json'));
    assert.equal(manifest.review!.silent, true);
    assert.equal(manifest.review!.sha256, sha(await readFile(reviewFile)));
    assert.equal((await readdir(path.join(dir, 'frames'))).filter(f => f.endsWith('.exr')).length, 24);
  });
  it('84, 85: an interrupted frame 12 is detected as partial and only that frame is rendered again', () => {
    assert.deepEqual(first.interrupted, [12]);
    assert.throws(() => readExr(Buffer.alloc(0)), /Not an OpenEXR/);
    assert.deepEqual(second.repaired, [12]);
    assert.deepEqual(second.rendered, []);
    assert.deepEqual(second.kept, Array.from({ length: 24 }, (_, i) => i).filter(i => i !== 12));
  });
  it('86: the 23 untouched frame digests are unchanged and frame 12 matches a clean render', () => {
    for (let i = 0; i < 24; i++) if (i !== 12) assert.equal(after.get(i), before12.get(i), `frame ${i}`);
    assert.notEqual(before12.get(12), after.get(12), 'the truncated file was replaced');
    assert.equal(after.get(12), cleanFrame12);
  });
  it('87: a resumed sequence refuses a different renderer build, and a manifest refuses mixed builds', async () => {
    const other = h2Plan('engine-b').plan;
    await assert.rejects(renderSequence(dir, take, other, 'engine-b'), (e: unknown) => e instanceof ShotError && /refusing to mix/.test((e as Error).message));
    const mixed: FrameMeta[] = second.frames.map((f, i) => (i === 5 ? { ...f, renderer: { ...f.renderer, engineDigest: 'engine-b' } } : f));
    assert.throws(() => sequenceManifest(plan, mixed), /mixes 2 renderer builds/);
  });
  it('88: the review file is silent H.264 from the local encoder, BT.709 / sRGB tagged', { ...needsFfmpeg }, () => {
    const p = probeReview(reviewFile);
    assert.deepEqual(p.streams.map(s => s.codec_type), ['video'], 'no audio stream');
    assert.equal(p.streams[0].codec_name, 'h264');
    assert.deepEqual([p.streams[0].width, p.streams[0].height], [320, 180]);
    assert.equal(p.streams[0].color_transfer, 'iec61966-2-1');
    assert.match(FFMPEG!, /^ffmpeg version /);
  });
  it('89: decoding gives 24 ordered frames and exactly one second', { ...needsFfmpeg }, () => {
    const p = probeReview(reviewFile);
    assert.equal(p.streams[0].nb_read_frames, '24');
    assert.equal(decoded.length, 24);
    assert.ok(Math.abs(p.duration - 1) < 1e-3, `duration ${p.duration}`);
    p.frameTimes.forEach((t, i) => assert.ok(Math.abs(t - i / 24) < 1e-4, `pts ${i}: ${t}`));
  });
  it('90: one publication and one logical charge, however often the reply is lost', async () => {
    const pubs = new LocalShotPublications(), ledger = new MockSettlement();
    assert.match(pubs.source + ledger.source, /local adapter.*local mock/);
    const md = manifestDigestOf(manifest);
    const a = pubs.publish({ shotId: plan.shotId, planDigest: manifest.planDigest, manifestDigest: md });
    const b = pubs.publish({ shotId: plan.shotId, planDigest: manifest.planDigest, manifestDigest: md });
    assert.equal(a.publicationId, b.publicationId);
    assert.equal(pubs.list().length, 1);
    ledger.lostReplies = 1;
    const req = { idempotencyKey: `settle:${md}`, quoteId: 'quote-h2-1', shotId: plan.shotId, planDigest: manifest.planDigest, manifestDigest: md, frames: 24, reviewSha256: manifest.review?.sha256 ?? 'none' };
    const receipt = await settleOnce(ledger, req);
    assert.equal(await settleOnce(ledger, req).then(r => r.receiptId), receipt.receiptId);
    assert.equal(ledger.charges.length, 1);
    await assert.rejects(ledger.settle({ ...req, idempotencyKey: 'other', manifestDigest: 'x' }), /already settled/);
  });
});

describe('91–100 Film receiving evidence (local decoder only)', () => {
  it('91: the sequence and the review file map to one frozen take', () => {
    assert.ok(second.frames.every(f => f.take.takeDigest === take.digest && f.planDigest === manifest.planDigest));
    assert.equal(manifest.take.takeId, 'take-a');
    for (const m of masters) assert.equal(readExr(m).text['scenographist:take'], `take-a ${take.digest}`);
  });
  it('92: records the receiver and its version: ffmpeg as a decoder, not a named film workflow', { ...needsFfmpeg }, () => {
    const receiver = { name: 'ffmpeg/ffprobe', version: FFMPEG, role: 'decoder-level receiver; a named film workflow (e.g. Blender, DaVinci Resolve) is not installed here' };
    assert.match(receiver.version!, /^ffmpeg version \S+/);
  });
  it('93: reopens the EXR masters independently: 24 frames at the display window, a linear value above 1 survives', { ...needsFfmpeg }, () => {
    const img = readExr(masters[0]);
    assert.deepEqual([img.dataWindow, img.displayWindow], [[0, 0, 319, 179], [0, 0, 319, 179]]);
    const pattern = path.join(dir, 'frames', `${plan.shotId}.%05d.exr`);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-framerate', '24', '-i', pattern, '-count_frames', '-show_entries', 'stream=codec_name,width,height,nb_read_frames', '-of', 'json'], { encoding: 'utf8' });
    const s = JSON.parse(probe.stdout).streams[0];
    assert.deepEqual([s.codec_name, s.width, s.height, s.nb_read_frames], ['exr', 320, 180, '24']);
    // ffmpeg's own EXR decoder, as 32-bit float planar GBR: the beacon keeps its scene-linear value.
    const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', path.join(dir, 'frames', manifest.sequence[0].file), '-f', 'rawvideo', '-pix_fmt', 'gbrpf32le', '-'], { maxBuffer: 1 << 26 }).stdout;
    const W = 320, H = 180, plane = W * H, f = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
    let maxR = 0;
    for (let i = 0; i < plane; i++) maxR = Math.max(maxR, f[2 * plane + i]);
    assert.ok(Math.abs(maxR - HDR_BEACON[0]) < 0.01, `max R ${maxR} (beacon ${HDR_BEACON[0]})`);
  });
  it('94: first and last frame composition match the reference render after decode', { ...needsFfmpeg }, () => {
    for (const i of [0, 23]) {
      const d = meanAbs(decoded[i], display[i].rgb);
      assert.ok(d < 2.5, `frame ${i}: mean abs difference ${d.toFixed(2)} codes`);
    }
    assert.ok(meanAbs(decoded[0], decoded[23]) > 2, 'first and last frames differ (the exhibit moved)');
  });
  it('95: at the midpoint every expected object is present with its colour; the mover sits on the marker', { ...needsFfmpeg }, () => {
    const meta = second.frames.find(f => f.index === 12)!, W = plan.render.width;
    const expected = ['beacon', 'centre-marker', 'exhibit-1', 'exhibit-2', 'floor', 'graphic', 'opening', 'screen', 'speaker', 'stand'];
    assert.deepEqual(Object.keys(meta.landmarks).sort(), expected, 'no omissions');
    for (const [id, l] of Object.entries(meta.landmarks)) {
      if (l.x === null || l.y === null) continue;
      const got = px(decoded[12], W, l.x, l.y), ref = px(display[12].rgb, W, l.x, l.y);
      got.forEach((v, c) => assert.ok(Math.abs(v - ref[c]) <= 12, `${id} channel ${c}: ${v} vs ${ref[c]}`));
    }
    assert.ok(Math.abs(meta.landmarks['exhibit-2'].centroidX - meta.landmarks['centre-marker'].centroidX) < 3);
  });
  it('96: colour patches after the declared transform: view applied once, HDR clipped once', { ...needsFfmpeg }, () => {
    const meta = second.frames.find(f => f.index === 12)!, W = plan.render.width;
    const chart = meta.landmarks.graphic; // the patch chart; sample each patch's quadrant centre from the master
    assert.ok(chart.x !== null);
    const img = readExr(masters[12]);
    // Each patch's centre, projected with the shot camera (chart: 1.2 × 0.6 m at (2.2, 1.7), front face z = -2.89).
    const camera = cameraOf(take, plan.camera.id, plan.camera.revision);
    for (const p of PATCHES) {
      const q = projectPoint(camera, W, plan.render.height, [2.2 - 0.6 + p.uv[0] * 1.2, 1.7 + 0.3 - p.uv[1] * 0.6, -2.89])!;
      const [x, y] = [Math.floor(q[0]), Math.floor(q[1])];
      const lin = Array.from(img.linear.subarray((y * W + x) * 3, (y * W + x) * 3 + 3));
      lin.forEach((v, c) => assert.ok(Math.abs(v - srgbDecode(p.srgb[c] / 255)) < 0.003, `${p.name} master channel ${c}: ${v}`));
      px(decoded[12], W, x, y).forEach((v, c) => assert.ok(Math.abs(v - p.srgb[c]) <= 8, `${p.name} channel ${c} after decode: ${v} vs ${p.srgb[c]}`));
    }
    // Grey 128 would read ~186 if the view were applied twice; the HDR beacon clips to white once.
    assert.equal(displayByte(srgbDecode(128 / 255)), 128);
    const beacon = meta.landmarks.beacon;
    assert.ok(beacon.x !== null);
    px(decoded[12], W, beacon.x!, beacon.y!).forEach(v => assert.ok(v >= 245, `beacon ${v}`));
  });
  it('97: cadence is 24 fps and the S12 hold lasts 13 frames at playback', { ...needsFfmpeg }, async () => {
    const p = probeReview(reviewFile);
    for (let i = 1; i < p.frameTimes.length; i++) assert.ok(Math.abs(p.frameTimes[i] - p.frameTimes[i - 1] - 1 / 24) < 1e-4);
    const { take: t, plan: tp } = s12TransitionPlan(ENGINE), tt = readTake(t.bundle, t.digest);
    const tdir = await mkdtemp(path.join(os.tmpdir(), 'transition-'));
    const run = await renderSequence(tdir, tt, tp, ENGINE);
    const ms = await Promise.all(run.frames.sort((a, b) => a.index - b.index).map(f => readFile(path.join(tdir, 'frames', f.file))));
    const file = path.join(tdir, 'transition.mp4');
    encodeReview(displayFramesFromMasters(ms), tp.rate, file);
    const frames = decodeReview(file, 160, 90), probe = probeReview(file);
    assert.equal(frames.length, 48);
    assert.ok(Math.abs(probe.duration - 2) < 1e-3);
    const still = (i: number) => meanAbs(frames[i], frames[i + 1]) < 0.75;
    const held = Array.from({ length: 47 }, (_, i) => still(i));
    // Frames 12–24 show one project time: 12 consecutive unchanged steps = a 13-frame (13/24 s) hold.
    assert.deepEqual(held.slice(12, 24), Array(12).fill(true));
    assert.equal(held[11], false);
    assert.equal(held[24], false);
  });
  it('98: an empty mesh is refused by the recipe, isolating it from receiver-side USD material issues (S08)', () => {
    const raw = JSON.parse(Buffer.from(takeFile.bundle).toString('utf8'));
    const empty = Buffer.from(JSON.stringify({ units: 'metres', positions: [], uvs: [], indices: [] }));
    raw.files['meshes/stand.json'] = empty.toString('base64');
    const entry = raw.manifest.files.find((f: { path: string }) => f.path === 'meshes/stand.json');
    entry.bytes = empty.length; entry.sha256 = sha(empty);
    assert.throws(() => readTake(encodeBundle(raw), manifestDigest(raw.manifest)), (e: unknown) => e instanceof TakeError && e.code === 'missing' && e.assetId === 'stand');
  });
});
