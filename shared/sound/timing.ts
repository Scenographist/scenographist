/**
 * Synchronisation (#387) against S09's integer ticks. Every sample position is
 * computed from an absolute tick with integer arithmetic, never by adding up
 * per-block durations, so there is no cumulative rounding:
 *
 *   sample(tick) = floor(tick · sampleRate / ticksPerSecond)
 *
 * The transport is a pure state machine; the preview turns its decisions into
 * Web Audio start/stop calls, and the offline renderer into sample offsets.
 */
import { containsPoint } from "../lens/experience/geometry";
import {
  loopPolicySchema,
  timeBaseSchema,
  type LoopPolicy,
  type TimeBase,
} from "./ports";

export function checkTimeBase(raw: unknown): TimeBase {
  return timeBaseSchema.parse(raw);
}

/** Exact floor(tick · rate / ticksPerSecond). */
export function tickToSample(
  tick: number,
  timeBase: TimeBase,
  sampleRate: number,
): number {
  if (!Number.isSafeInteger(tick) || tick < 0)
    throw new RangeError("Ticks are non-negative integers");
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 1)
    throw new RangeError("Sample rate must be a positive integer");
  const s =
    (BigInt(tick) * BigInt(sampleRate)) / BigInt(timeBase.ticksPerSecond);
  if (s > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError("Sample offset is too large");
  return Number(s);
}

/** The first tick at or after a sample, so tickToSample(sampleToTick(s)) >= s. */
export function sampleToTick(
  sample: number,
  timeBase: TimeBase,
  sampleRate: number,
): number {
  if (!Number.isSafeInteger(sample) || sample < 0)
    throw new RangeError("Samples are non-negative integers");
  const n = BigInt(sample) * BigInt(timeBase.ticksPerSecond);
  const d = BigInt(sampleRate);
  return Number((n + d - BigInt(1)) / d);
}

/** The video frame a tick falls in, from the rational frame rate. */
export function tickToFrame(tick: number, timeBase: TimeBase): number {
  const { numerator, denominator } = timeBase.frameRate;
  return Number(
    (BigInt(tick) * BigInt(numerator)) /
      (BigInt(timeBase.ticksPerSecond) * BigInt(denominator)),
  );
}

export interface Cue {
  id: string;
  emitterId: string;
  tick: number;
  /** one_shot fires once per pass; start begins a sustained source that seeks into its buffer. */
  kind: "one_shot" | "start";
}

export interface Fired {
  cueId: string;
  emitterId: string;
  tick: number;
  pass: number;
}

/**
 * Cue transport. Invariants:
 * - advance(to) fires cues with from <= tick < to, each at most once per loop pass;
 * - seek never fires a one-shot it skipped over, forward or backward;
 * - a backward seek re-arms cues at or after the new playhead and cancels what was scheduled;
 * - pause keeps the playhead; resume continues from the same sample offset.
 */
export class CueTransport {
  private playhead = 0;
  private pass = 0;
  private playing = false;
  private fired = new Set<string>();
  private readonly cues: Cue[];
  private readonly loop: LoopPolicy | null;

  constructor(cues: Cue[], loop: LoopPolicy | null = null) {
    const ids = new Set<string>();
    for (const c of cues) {
      if (!Number.isSafeInteger(c.tick) || c.tick < 0)
        throw new RangeError(`Cue ${c.id} needs a non-negative integer tick`);
      if (ids.has(c.id)) throw new Error(`Duplicate cue ID: ${c.id}`);
      ids.add(c.id);
    }
    this.cues = [...cues].sort(
      (a, b) => a.tick - b.tick || (a.id < b.id ? -1 : 1),
    );
    this.loop = loop ? loopPolicySchema.parse(loop) : null;
  }

  get tick() {
    return this.playhead;
  }
  get isPlaying() {
    return this.playing;
  }
  get loopPass() {
    return this.pass;
  }

  play() {
    this.playing = true;
  }
  pause() {
    this.playing = false;
    return { tick: this.playhead };
  }

  private fireRange(from: number, to: number, out: Fired[]) {
    for (const c of this.cues) {
      if (c.tick < from || c.tick >= to) continue;
      const key = `${this.pass}:${c.id}`;
      if (this.fired.has(key)) continue;
      this.fired.add(key);
      out.push({
        cueId: c.id,
        emitterId: c.emitterId,
        tick: c.tick,
        pass: this.pass,
      });
    }
  }

  /** Moves the playhead by a whole number of ticks while playing and returns the cues to fire. */
  advance(ticks: number): Fired[] {
    if (!Number.isSafeInteger(ticks) || ticks < 0)
      throw new RangeError("Advance by a non-negative integer of ticks");
    const out: Fired[] = [];
    if (!this.playing || ticks === 0) return out;
    let remaining = ticks;
    while (remaining > 0) {
      const end =
        this.loop && this.playhead < this.loop.endTick
          ? this.loop.endTick
          : Infinity;
      const step = Math.min(remaining, end - this.playhead);
      this.fireRange(this.playhead, this.playhead + step, out);
      this.playhead += step;
      remaining -= step;
      if (this.loop && this.playhead === this.loop.endTick) {
        this.pass += 1;
        this.playhead = this.loop.startTick;
      }
    }
    return out;
  }

  /**
   * Jumps without firing. Returns the cue IDs whose scheduled playback must be
   * cancelled (all of them on a backward seek) and the sustained sources that
   * should be sounding at the new playhead.
   */
  seek(tick: number): { cancel: string[]; sustained: Cue[] } {
    if (!Number.isSafeInteger(tick) || tick < 0)
      throw new RangeError("Seek to a non-negative integer tick");
    const backward = tick < this.playhead;
    let cancel: string[] = [];
    if (backward) {
      cancel = this.cues
        .filter((c) => this.fired.has(`${this.pass}:${c.id}`))
        .map((c) => c.id);
      for (const c of this.cues)
        if (c.tick >= tick) this.fired.delete(`${this.pass}:${c.id}`);
    }
    // Nothing fires here. advance() only fires cues at or after the playhead,
    // so a cue the seek jumped over can never fire late.
    this.playhead = tick;
    return {
      cancel,
      sustained: this.cues.filter((c) => c.kind === "start" && c.tick <= tick),
    };
  }
}

/** Where a sustained source should be in its buffer at the playhead, in frames. */
export function bufferOffset(
  cueTick: number,
  playheadTick: number,
  timeBase: TimeBase,
  sampleRate: number,
): number {
  if (playheadTick < cueTick) return 0;
  return (
    tickToSample(playheadTick, timeBase, sampleRate) -
    tickToSample(cueTick, timeBase, sampleRate)
  );
}

/**
 * A stem whose decode finished late joins at the current playhead, not at its
 * cue: it starts part-way in, waits, or is skipped if it has already ended.
 */
export function lateDecodeStart(
  cueTick: number,
  playheadTick: number,
  frames: number,
  timeBase: TimeBase,
  sampleRate: number,
):
  | { start: "now"; offsetFrames: number }
  | { start: "at_cue"; inTicks: number }
  | { start: "skip"; reason: "ended" } {
  if (playheadTick < cueTick)
    return { start: "at_cue", inTicks: cueTick - playheadTick };
  const offsetFrames = bufferOffset(
    cueTick,
    playheadTick,
    timeBase,
    sampleRate,
  );
  return offsetFrames >= frames
    ? { start: "skip", reason: "ended" }
    : { start: "now", offsetFrames };
}

export interface ZoneOutline {
  id: string;
  outline: { x: number; z: number }[];
}

/**
 * Zone entries from a recorded listener path: one entry per outside-to-inside
 * transition. Starting inside a zone is not an entry, because no transition
 * was recorded. Points on the boundary count as inside.
 */
export function zoneEntries(
  path: { tick: number; position: { x: number; z: number } }[],
  zones: ZoneOutline[],
) {
  const out: { zoneId: string; tick: number }[] = [];
  for (const zone of zones) {
    let inside: boolean | null = null;
    for (const p of path) {
      const now = containsPoint(p.position, zone.outline);
      if (inside === false && now) out.push({ zoneId: zone.id, tick: p.tick });
      inside = now;
    }
  }
  return out.sort((a, b) => a.tick - b.tick || (a.zoneId < b.zoneId ? -1 : 1));
}
