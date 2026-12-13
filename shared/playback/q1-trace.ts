/**
 * #150 Q1, shared playback proof: one hold and release on the Q1 three-room
 * transition, driven through the #380 engine and exported as a deterministic
 * trace for S12's cross-session receipt (#404).
 *
 * IDs and rates follow S12's canonical fixture (#424, `q1-three-room/1`):
 * light `key-light`, track `trk-key-fade`, cue `cue-hold-b`, 24 fps, a
 * 48-frame transition (frames 0–47), 48 kHz audio, take B shifting the cue by
 * 1 s. Once #424 lands, Q1_IDS below can import from it; a test pins equality.
 *
 * The trace carries project ticks, frames and audio samples only. Wall time,
 * display rate and how long the operator held never appear in it, so the
 * same inputs give the same bytes on any machine. This is engine fixture
 * evidence, not a receiver pass.
 */
import { Playback, Recorder, gainAt, sampleTracks, type Fire, type LoggedInput, type PlaybackEvent } from "./engine";
import { canonicalJson, sha256 } from "./targets";
import type { Score } from "./score";
import { TICKS_PER_SECOND, framesToTicks, seconds } from "./ticks";

export const Q1_IDS = {
  fixtureVersion: "q1-three-room/1",
  sceneId: "authored-museum",
  light: "key-light",
  track: "trk-key-fade",
  cue: "cue-hold-b",
  rate: { num: 24, den: 1 },
  frames: { first: 0, last: 47 },
  audioSampleRate: 48000,
  bShiftSeconds: 1,
  takes: { A: { takeId: "take-a", sceneRevision: 7 }, B: { takeId: "take-b", sceneRevision: 8 } },
  /** Emitter from #424 (proposed by S12, open to S10) whose gain follows the cue. */
  emitter: { id: "emitter-speaker", anchorObjectId: "speaker" },
} as const;
/** Proposed here for the emitter's gain lane; not yet named by S10 (#387). */
export const Q1_GAIN_TRACK = "trk-emitter-speaker-gain";

const RATE = Q1_IDS.rate;
const FRAMES = Q1_IDS.frames.last - Q1_IDS.frames.first + 1; // 48
const frameTicks = (f: number) => framesToTicks(f, RATE);
/** The hold in take A is at 1 s; B moves it by `bShiftSeconds`. */
export const HOLD_SECONDS = { A: 1, B: 1 + Q1_IDS.bShiftSeconds } as const;

/** The Q1 transition score for take A or B: a manual hold that, on Go, fades the key light and the emitter up over 48 frames. */
export function q1Score(take: "A" | "B"): Score {
  const fade = [{ at: 0, value: 0 }, { at: frameTicks(FRAMES), value: 1 }];
  return {
    version: 1, frameRate: { ...RATE }, durationTicks: seconds(6), loop: null,
    tracks: [
      { id: Q1_IDS.track, target: { kind: "light", id: Q1_IDS.light }, param: "intensity", base: 0 },
      { id: Q1_GAIN_TRACK, target: { kind: "object", id: Q1_IDS.emitter.anchorObjectId }, param: "gain", base: 0 },
    ],
    cues: [{
      id: Q1_IDS.cue, label: "Hold before room B; Go releases the transition", order: 0,
      trigger: { type: "manual", at: seconds(HOLD_SECONDS[take]) },
      changes: [{ trackId: Q1_IDS.track, curve: "linear", points: fade }, { trackId: Q1_GAIN_TRACK, curve: "linear", points: fade.map((p) => ({ ...p })) }],
    }],
  };
}

/** Sample index of a tick at the Q1 audio rate. 705,600,000 / 48,000 = 14,700 exactly. */
export function sampleOf(tick: number) {
  if (tick % (TICKS_PER_SECOND / Q1_IDS.audioSampleRate) !== 0) throw new RangeError(`Tick ${tick} is not on a ${Q1_IDS.audioSampleRate} Hz sample`);
  return tick / (TICKS_PER_SECOND / Q1_IDS.audioSampleRate);
}
const frameOf = (tick: number) => (tick * RATE.num) / (RATE.den * TICKS_PER_SECOND);

export interface TraceEvent { type: PlaybackEvent["type"]; cueId: string | null; tick: number; frame: number; sample: number | null }
export interface Checkpoint {
  /** Frame of the 48-frame transition, counted from the release. */
  transitionFrame: number;
  tick: number; frame: number; sample: number | null;
  light: number;
  gain: number | null;
}

export interface Q1Trace {
  format: "scenographist.q1-playback-trace/1";
  kind: "fixture";
  fixture: { version: string; sceneId: string; takeId: string; sceneRevision: number; ids: string[]; rate: { num: number; den: number } };
  scoreDigest: string;
  /** Inputs without wall time: what happened, at which project tick. */
  inputs: { seq: number; tick: number; kind: string }[];
  events: TraceEvent[];
  releaseTick: number;
  /** One row per transition frame (0–47) and the settled frame 48: the times S07 renders and S10 aligns. */
  checkpoints: Checkpoint[];
  limits: string[];
}

/**
 * Run the take live: play, wait at the hold for `holdWallMs` of operator time,
 * Go, play to the end. The display loop ticks at `displayHz`; neither value
 * may reach the trace.
 */
export async function q1Trace(take: "A" | "B", opts: { holdWallMs?: number; displayHz?: number; audio?: boolean } = {}): Promise<Q1Trace> {
  const score = q1Score(take);
  const { holdWallMs = 2500, displayHz = 60, audio = true } = opts;
  const pb = new Playback(score);
  let wall = 0;
  const rec = new Recorder(pb, () => wall);
  const frameMs = 1000 / displayHz;
  rec.input({ kind: "play" });
  // Display loop: advance by each frame's elapsed time; at the hold, time stands still while the wall clock runs.
  let heldSince: number | null = null;
  for (let guard = 0; guard < 100_000 && pb.playing; guard++) {
    wall += frameMs;
    if (pb.held) {
      heldSince ??= wall;
      if (wall - heldSince >= holdWallMs) rec.input({ kind: "go" });
      continue;
    }
    pb.advance(Math.round(frameMs * (TICKS_PER_SECOND / 1000)));
  }
  const fire = pb.fires.find((f) => f.cueId === Q1_IDS.cue);
  if (!fire) throw new Error("The hold was never released");
  return build(take, score, rec.log, pb.events, pb.fires, fire.tick, audio);
}

async function build(take: "A" | "B", score: Score, log: LoggedInput[], events: PlaybackEvent[], fires: Fire[], releaseTick: number, audio: boolean): Promise<Q1Trace> {
  const t = Q1_IDS.takes[take];
  const at = (tick: number) => ({ tick, frame: frameOf(tick), sample: audio ? sampleOf(tick) : null });
  const checkpoints: Checkpoint[] = [];
  for (let f = 0; f <= FRAMES; f++) {
    const tick = releaseTick + frameTicks(f);
    const light = sampleTracks(score, fires, tick, "intensity").find((v) => v.trackId === Q1_IDS.track)!.value;
    const gain = audio ? gainAt(score, fires, tick).find((v) => v.trackId === Q1_GAIN_TRACK)!.value : null;
    checkpoints.push({ transitionFrame: f, ...at(tick), light, gain });
  }
  return {
    format: "scenographist.q1-playback-trace/1", kind: "fixture",
    fixture: { version: Q1_IDS.fixtureVersion, sceneId: Q1_IDS.sceneId, takeId: t.takeId, sceneRevision: t.sceneRevision,
      ids: [Q1_IDS.light, Q1_IDS.track, Q1_IDS.cue, ...(audio ? [Q1_IDS.emitter.id, Q1_GAIN_TRACK] : [])], rate: { ...RATE } },
    scoreDigest: await sha256(canonicalJson(score)),
    inputs: log.map((i) => ({ seq: i.seq, tick: i.tick, kind: i.input.kind })),
    events: events.map((e) => ({ type: e.type, cueId: "cueId" in e ? e.cueId : null, ...at("tick" in e ? e.tick : 0) })),
    releaseTick,
    checkpoints,
    limits: [
      "Engine fixture run in a test process: not a receiver, renderer, audio device or person.",
      "Wall time, display rate and operator hold length are excluded by design.",
      "The take digest awaits S05's frozen-take manifest (#374); scoreDigest identifies the score only.",
      `${Q1_GAIN_TRACK} is a proposed ID for the emitter gain lane, open to S10 (#387).`,
      ...(audio ? [] : ["Silent preview: no audio clock, so sample offsets and gain are not reported."]),
    ],
  };
}

/** The trace's canonical bytes and digest, for attaching to the Q1 receipt. */
export async function traceDigest(trace: Q1Trace) { return sha256(canonicalJson(trace)); }
