/** Optional local ImageIO receipt for the CPU fixture. This is not a CI tool or GPU probe. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readExr } from '../../native/render/exr';
import { manifestDigestOf, renderSequence, sequenceManifest } from '../../native/render/sequence';
import { renderStill } from '../../native/render/still';
import { readTake } from '../../native/render/take-manifest';
import { frozenFixture } from '../../native/render/testing/fixture';
import { h2Plan } from '../../native/render/testing/shot-plan';

const target = process.argv[2];
if (process.platform !== 'darwin' || !target) throw new Error('Usage on macOS: node --import tsx scripts/native-render/fixture-receipt.ts <new output JSON>');

const root = await mkdtemp(path.join(os.tmpdir(), 'scenographist-imageio-'));
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

try {
  const decoded = path.join(root, 'decoded');
  await mkdir(decoded);
  const receiver = '/usr/bin/sips';
  function receive(file: string, width: number, height: number) {
    const destination = path.join(decoded, path.basename(file, path.extname(file)) + '.png');
    execFileSync(receiver, ['-s', 'format', 'png', file, '--out', destination]);
    const result = execFileSync(receiver, ['-g', 'pixelWidth', '-g', 'pixelHeight', destination], { encoding: 'utf8' });
    const measured = [Number(/pixelWidth:\s*(\d+)/.exec(result)?.[1]), Number(/pixelHeight:\s*(\d+)/.exec(result)?.[1])];
    if (measured[0] !== width || measured[1] !== height) throw new Error(`Receiver dimensions differ for ${path.basename(file)}`);
    return { width: measured[0], height: measured[1] };
  }

  const stillTake = await frozenFixture();
  const stills = [];
  for (const profile of ['preview', 'final'] as const) {
    const still = renderStill(stillTake.bundle, { takeDigest: stillTake.digest, cameraId: 'cam-1', profile, seed: 7 }, 'pinned-reference');
    const file = path.join(root, profile + '.png');
    await writeFile(file, still.png);
    stills.push({ profile, ...still.metadata.output, ...receive(file, still.metadata.width, still.metadata.height) });
  }

  const engine = 'codex-19-imageio-fixture';
  const { take, plan } = await h2Plan(engine);
  const verified = readTake(take.bundle, take.digest);
  const interrupted = await renderSequence(root, verified, plan, engine, { interrupt: i => i === 12 ? 'truncate' : undefined });
  const recovered = await renderSequence(root, verified, plan, engine);
  const manifest = sequenceManifest(plan, recovered.frames);
  const prior = new Map(interrupted.frames.map(frame => [frame.index, frame.output.sha256]));
  const unchanged = manifest.sequence.filter(frame => prior.get(frame.index) === frame.sha256).map(frame => frame.index);
  if (unchanged.length !== 23 || JSON.stringify(recovered.repaired) !== '[12]') throw new Error('Recovery changed more than the interrupted frame');
  const frames = [];
  for (const frame of manifest.sequence) {
    const file = path.join(root, 'frames', frame.file);
    const bytes = await readFile(file);
    const own = readExr(bytes);
    if (hash(bytes) !== frame.sha256 || own.width !== 320 || own.height !== 180) throw new Error(`Frame ${frame.index} differs from the manifest`);
    frames.push({ index: frame.index, sha256: frame.sha256, bytes: frame.bytes, ...receive(file, own.width, own.height) });
  }
  await writeFile(target, JSON.stringify({
    evidence: 'cpu-fixture',
    receiver: execFileSync(receiver, ['--version'], { encoding: 'utf8' }).trim(),
    receiverMethod: 'Apple ImageIO decoded each source to PNG and reported the decoded dimensions',
    runtime: { node: process.versions.node, platform: process.platform, arch: process.arch },
    stillTakeDigest: stillTake.digest,
    stills, film: { takeDigest: manifest.take.takeDigest, rate: manifest.rate, durationSeconds: manifest.durationSeconds,
      manifestSha256: manifestDigestOf(manifest), interrupted: interrupted.interrupted, repaired: recovered.repaired, unchanged, frames },
  }, null, 2) + '\n', { flag: 'wx' });
} finally {
  await rm(root, { recursive: true, force: true });
}
