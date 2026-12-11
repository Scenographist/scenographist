/**
 * #380 T1: replaying a rehearsal. A record pins the take, its digest, asset
 * digests, a seed and the ordered inputs with their project positions. Replay
 * refuses a record whose take or assets differ from the manifest, and drives
 * the transport from simulated display updates at any rate: inputs apply at
 * their recorded project position, so the display rate never changes cue order,
 * resolved targets or sampled state.
 */
import { Playback, type LoggedInput, type PlaybackEvent, type TrackValue } from "./engine";
import { PLAYBACK_SCORE_VERSION, type Score } from "./score";
import { canonicalJson, resolveTargets, sha256, type PlaybackManifest, type Resolution } from "./targets";
import { msToTicks } from "./ticks";

export const REPLAY_FORMAT = "scenographist.replay/1";
export interface ReplayRecord {
  format: typeof REPLAY_FORMAT;
  scoreVersion: typeof PLAYBACK_SCORE_VERSION;
  scoreDigest: string;
  takeId: string;
  takeDigest: string;
  assetDigests: Record<string, string | null>;
  /** Pinned for any seeded behaviour; the v1 engine has none, so it must only match. */
  seed: string;
  inputs: LoggedInput[];
}

export class ReplayMismatch extends Error {
  constructor(readonly problems: string[]) { super(`Replay refused: ${problems.join("; ")}`); }
}

export async function scoreDigest(score: Score) { return sha256(canonicalJson(score)); }

export async function makeRecord(score: Score, manifest: PlaybackManifest, seed: string, inputs: LoggedInput[]): Promise<ReplayRecord> {
  return { format: REPLAY_FORMAT, scoreVersion: PLAYBACK_SCORE_VERSION, scoreDigest: await scoreDigest(score), takeId: manifest.takeId, takeDigest: manifest.digest,
    assetDigests: { ...manifest.assetDigests }, seed, inputs: inputs.map((i) => ({ ...i })) };
}

/** Why a record cannot replay against this score and take; empty when it can. */
export async function replayProblems(record: ReplayRecord, score: Score, manifest: PlaybackManifest): Promise<string[]> {
  const problems: string[] = [];
  if (record.format !== REPLAY_FORMAT || record.scoreVersion !== PLAYBACK_SCORE_VERSION) problems.push("Unsupported replay format");
  if (record.takeId !== manifest.takeId) problems.push(`Take ${record.takeId} is not ${manifest.takeId}`);
  if (record.takeDigest !== manifest.digest) problems.push("Take digest differs");
  if (record.scoreDigest !== (await scoreDigest(score))) problems.push("Score digest differs");
  const keys = new Set([...Object.keys(record.assetDigests), ...Object.keys(manifest.assetDigests)]);
  for (const key of Array.from(keys).sort())
    if ((record.assetDigests[key] ?? null) !== (manifest.assetDigests[key] ?? null)) problems.push(`Asset digest differs: ${key}`);
  if (!record.seed) problems.push("Seed missing");
  for (let i = 1; i < record.inputs.length; i++) if (record.inputs[i].seq <= record.inputs[i - 1].seq) problems.push("Inputs out of order");
  return problems;
}

export interface ReplayResult {
  resolution: Resolution;
  events: PlaybackEvent[];
  cueOrder: { cueId: string; tick: number; pass: number }[];
  samples: Map<string, TrackValue[]>;
  finalTick: number;
  /** Project tick after each simulated display update, for pause and pacing checks. */
  ticksByFrame: number[];
}

/**
 * Drive the transport from display updates at `displayHz` for `wallSeconds`.
 * Inputs apply once project time is at their recorded position and the wall
 * clock has reached their `wallMs`, if recorded.
 */
export async function replay(record: ReplayRecord, score: Score, manifest: PlaybackManifest, opts: { displayHz: number; wallSeconds: number; sampleTicks?: number[] }): Promise<ReplayResult> {
  const problems = await replayProblems(record, score, manifest);
  if (problems.length) throw new ReplayMismatch(problems);
  const resolution = resolveTargets(score, manifest);
  if (!resolution.ok) throw new ReplayMismatch(resolution.dangling.map((d) => `Dangling ${d.target.kind} ${d.target.id} on ${d.owner} ${d.ownerId}`));
  const pb = new Playback(score, opts.sampleTicks ?? []);
  const inputs = [...record.inputs];
  const frameMs = 1000 / opts.displayHz, frames = Math.round(opts.wallSeconds * opts.displayHz);
  const ticksByFrame: number[] = [];
  for (let f = 1; f <= frames; f++) {
    const wall = f * frameMs;
    let budget = pb.playing ? msToTicks(frameMs) : 0;
    for (let guard = 0; guard < 10_000; guard++) {
      const next = inputs[0];
      if (next && next.pass === pb.pass && next.tick === pb.tick && (next.wallMs ?? 0) <= wall) {
        pb.apply(next.input);
        inputs.shift();
        if (next.input.kind === "play") budget = 0;
        continue;
      }
      if (budget <= 0 || !pb.playing || pb.held) break;
      // Wait at a logged input's place until its wall time comes.
      if (next && next.pass === pb.pass && next.tick === pb.tick) break;
      const used = pb.advance(budget, next);
      budget -= used;
      if (used === 0) break;
    }
    ticksByFrame.push(pb.tick);
  }
  if (inputs.length) throw new ReplayMismatch([`${inputs.length} input(s) never reached their recorded position`]);
  return { resolution, events: pb.events, cueOrder: pb.events.flatMap((e) => (e.type === "cue" ? [{ cueId: e.cueId, tick: e.tick, pass: e.pass }] : [])), samples: pb.samples, finalTick: pb.tick, ticksByFrame };
}
