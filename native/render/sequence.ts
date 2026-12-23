/**
 * Local frame sequence (#392): stable frame files, a journal of accepted
 * frames, recovery that reruns only missing or damaged frames, and the
 * ordered sequence manifest. Frames are written to `<file>.partial` and
 * renamed; a frame counts only once the journal records its digest.
 */
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson } from './canonical';
import { renderFrame, type FrameMeta } from './frame';
import { planDigest, ShotError, type ShotPlan } from './shot';
import type { VerifiedTake } from './take-manifest';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
export interface JournalEntry { index: number; file: string; bytes: number; sha256: string; engineDigest: string; planDigest: string }
export interface SequenceRun { rendered: number[]; kept: number[]; repaired: number[]; interrupted: number[]; frames: FrameMeta[]; excluded: JournalEntry[] }

async function readJournal(file: string): Promise<JournalEntry[]> {
  const content = await readFile(file, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  });
  const lines = content.split('\n');
  const tail = lines.pop()!;
  if (tail) {
    // Every committed line ends in LF. Remove only the torn suffix so an
    // interrupted append cannot invalidate the previously accepted frames.
    await writeFile(file, lines.length ? lines.join('\n') + '\n' : '', { mode: 0o600 });
  }
  try {
    return lines.map(line => JSON.parse(line) as JournalEntry);
  } catch {
    throw new ShotError('Sequence journal has a damaged committed line');
  }
}

function readMetadata(content: string): FrameMeta | null {
  try {
    const value = JSON.parse(content);
    return value && typeof value === 'object' ? value as FrameMeta : null;
  } catch {
    return null;
  }
}

/**
 * Renders frames first..last into `dir/frames`, resuming from `dir/journal.jsonl`.
 * `interrupt` is a fault hook for tests: called before a frame is committed; returning
 * 'truncate' leaves half the bytes at the final path with no journal entry, as a frame
 * worker that died mid-write would, while the other frames carry on.
 */
export async function renderSequence(dir: string, take: VerifiedTake, plan: ShotPlan, engineDigest: string, o: { interrupt?: (index: number) => 'truncate' | undefined; foreign?: 'refuse' | 'exclude' } = {}): Promise<SequenceRun> {
  const frames = path.join(dir, 'frames'), journalFile = path.join(dir, 'journal.jsonl'), pd = planDigest(plan);
  await mkdir(frames, { recursive: true, mode: 0o700 });
  for (const f of await readdir(frames)) if (f.endsWith('.partial')) await rm(path.join(frames, f));
  let journal = await readJournal(journalFile);
  const isForeign = (j: JournalEntry) => j.planDigest !== pd || j.engineDigest !== engineDigest;
  const foreign = journal.find(isForeign);
  if (foreign && o.foreign !== 'exclude') throw new ShotError(`Sequence holds frame ${foreign.index} from ${foreign.engineDigest !== engineDigest ? `renderer ${foreign.engineDigest.slice(0, 12)}` : `plan ${foreign.planDigest.slice(0, 12)}`}; refusing to mix it with ${engineDigest.slice(0, 12)}`);
  const excluded = journal.filter(isForeign);
  if (excluded.length) {
    // Opt-in: historical records from another plan or build are set aside (kept for audit) and their frames rendered again.
    await appendFile(path.join(dir, 'journal.excluded.jsonl'), excluded.map(j => `${JSON.stringify(j)}\n`).join(''));
    journal = journal.filter(j => !isForeign(j));
    await writeFile(journalFile, journal.map(j => `${JSON.stringify(j)}\n`).join(''), { mode: 0o600 });
  }
  const run: SequenceRun = { rendered: [], kept: [], repaired: [], interrupted: [], frames: [], excluded };
  const latest = new Map(journal.map(j => [j.index, j]));
  for (let i = plan.frames.first; i <= plan.frames.last; i++) {
    const entry = latest.get(i), file = frameFileOf(plan, i);
    const metaFile = path.join(frames, `${path.basename(file, '.exr')}.json`);
    if (entry?.file === file) {
      const [bytes, meta] = await Promise.all([
        readFile(path.join(frames, file)).catch(() => null),
        readFile(metaFile, 'utf8').then(readMetadata, () => null),
      ]);
      if (bytes && bytes.length === entry.bytes && sha(bytes) === entry.sha256 &&
          meta?.index === i && meta.file === file && meta.planDigest === pd &&
          meta.output?.sha256 === entry.sha256 && meta.output.bytes === entry.bytes &&
          meta.renderer?.engineDigest === engineDigest && meta.take?.takeDigest === plan.take.takeDigest &&
          meta.camera?.id === plan.camera.id && meta.camera.revision === plan.camera.revision) {
        run.kept.push(i);
        run.frames.push(meta);
        continue;
      }
    }
    const damaged = await readFile(path.join(frames, frameFileOf(plan, i))).then(() => true, () => false);
    const { exr, meta } = renderFrame(take, plan, i, engineDigest);
    const target = path.join(frames, meta.file);
    if (o.interrupt?.(i) === 'truncate') { await writeFile(target, exr.subarray(0, exr.length >> 1)); run.interrupted.push(i); continue; }
    await writeFile(`${target}.partial`, exr, { mode: 0o600 });
    await rename(`${target}.partial`, target);
    await writeFile(metaFile, JSON.stringify(meta, null, 2), { mode: 0o600 });
    await appendFile(journalFile, `${JSON.stringify({ index: i, file: meta.file, bytes: exr.length, sha256: meta.output.sha256, engineDigest, planDigest: pd } satisfies JournalEntry)}\n`);
    (damaged || entry ? run.repaired : run.rendered).push(i);
    run.frames.push(meta);
  }
  return run;
}
const frameFileOf = (plan: ShotPlan, i: number) => `${plan.shotId}.${String(i).padStart(5, '0')}.exr`;

export interface SequenceManifest {
  recipe: ShotPlan['recipe']; shotId: string; planDigest: string;
  take: { takeId: string; takeDigest: string }; camera: { id: string; revision: number };
  rate: ShotPlan['rate']; frames: { first: number; last: number; count: number }; durationSeconds: string;
  renderer: FrameMeta['renderer']; evidence: 'cpu-fixture'; backend: FrameMeta['backend'];
  sequence: { index: number; frameId: string; file: string; outputTick: number; projectTicks: number[]; timeSeconds: string; bytes: number; sha256: string }[];
  review: { file: string; mediaType: 'video/mp4'; codec: string; silent: true; bytes: number; sha256: string } | null;
}

/** Ordered manifest; refuses gaps, duplicates, other plans, other takes and mixed renderer builds. */
export function sequenceManifest(plan: ShotPlan, frames: FrameMeta[], review: SequenceManifest['review'] = null): SequenceManifest {
  const pd = planDigest(plan), sorted = [...frames].sort((a, b) => a.index - b.index), count = plan.frames.last - plan.frames.first + 1;
  if (sorted.length !== count || sorted.some((f, k) => f.index !== plan.frames.first + k)) throw new ShotError(`Sequence needs frames ${plan.frames.first}–${plan.frames.last} exactly once`);
  const renderers = new Set(sorted.map(f => canonicalJson(f.renderer)));
  if (renderers.size !== 1) throw new ShotError(`Sequence mixes ${renderers.size} renderer builds`);
  const backends = new Set(sorted.map(f => canonicalJson(f.backend ?? null)));
  if (backends.size !== 1 || sorted[0].backend === undefined) throw new ShotError(`Sequence frames do not share one recorded backend (${backends.size} distinct)`);
  if (sorted.some(f => f.planDigest !== pd || f.take.takeDigest !== plan.take.takeDigest)) throw new ShotError('A frame belongs to a different plan or take');
  return {
    recipe: plan.recipe, shotId: plan.shotId, planDigest: pd, take: { takeId: plan.take.takeId, takeDigest: plan.take.takeDigest }, camera: plan.camera,
    rate: plan.rate, frames: { ...plan.frames, count }, durationSeconds: `${count * plan.rate.den}/${plan.rate.num}`, renderer: sorted[0].renderer, evidence: 'cpu-fixture', backend: sorted[0].backend,
    sequence: sorted.map(f => ({ index: f.index, frameId: f.frameId, file: f.file, outputTick: f.outputTick, projectTicks: f.projectTicks, timeSeconds: f.timeSeconds, bytes: f.output.bytes, sha256: f.output.sha256 })),
    review,
  };
}
export const manifestDigestOf = (m: SequenceManifest) => sha(Buffer.from(canonicalJson(m)));
