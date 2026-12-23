/**
 * #380 T1: a deterministic playback transport over integer ticks.
 *
 * Rules (also in docs/playback.md):
 * - Order: cues fire by tick, then `order`, then `id`. Inputs at one tick apply in `seq` order.
 * - Time cues fire when project time covers their tick; each advance covers a
 *   half-open window [from, to), so pausing, resuming or splitting an advance
 *   into any number of display updates never fires a cue twice.
 * - A manual cue holds project time at its tick until Go releases and fires it.
 *   Go with nothing held fires the earliest unfired manual cue already passed
 *   (for example after a seek). A Go with nothing eligible is ignored and logged,
 *   never queued: held cues do not consume later inputs.
 * - Zone entry fires only on an outside-to-inside change between presence
 *   inputs; leaving never fires. "once" fires once per pass; "every-entry" on
 *   each entry.
 * - Seek moves without dispatching events. Time cues before the target count
 *   as fired for sampled state ("chase"); anything at or after the target is
 *   forgotten and will fire again when reached. Manual and zone cues are never chased.
 * - Loop: reaching `end` returns to `start` and begins a new pass; every cue
 *   fired inside [start, end) is rearmed and fires again on the next pass.
 * - Sampled state is a pure function of the fire log and a tick (`sampleTracks`),
 *   so a backward seek reconstructs it exactly.
 */
import { compareCues, type Change, type Cue, type Score, type Target, type Track } from "./score";

export type Input =
  | { kind: "go" }
  | { kind: "presence"; zoneIds: string[] }
  | { kind: "play" }
  | { kind: "pause" }
  | { kind: "seek"; to: number };
/** An input as recorded: where in project time it happened, and its order. */
export interface LoggedInput { seq: number; pass: number; tick: number; input: Input; wallMs?: number }
export interface Fire { cueId: string; tick: number; seq: number; pass: number; chased?: true }
export type PlaybackEvent =
  | { type: "cue"; cueId: string; tick: number; pass: number }
  | { type: "hold"; cueId: string; tick: number; pass: number }
  | { type: "ignored"; input: Input["kind"]; tick: number; pass: number; reason: string }
  | { type: "loop"; tick: number; pass: number }
  | { type: "seek"; from: number; to: number; pass: number }
  | { type: "end"; tick: number; pass: number };
export interface TrackValue { trackId: string; target: Target; param: Track["param"]; value: number }

interface Segment { t0: number; from: number; change: Change }

function valueAt(base: number, seg: Segment | undefined, t: number): number {
  if (!seg) return base;
  const off = t - seg.t0;
  const points = seg.change.points[0].at > 0 ? [{ at: 0, value: seg.from }, ...seg.change.points] : seg.change.points;
  if (off < 0) return seg.from;
  const last = points[points.length - 1];
  if (off >= last.at) return last.value;
  let i = 0;
  while (points[i + 1].at <= off) i++;
  const a = points[i], b = points[i + 1];
  if (seg.change.curve === "step") return a.value;
  return a.value + ((b.value - a.value) * (off - a.at)) / (b.at - a.at);
}

/** Every track's value at a tick, given the cues fired so far. Pure; S07 and S10 read state through this. */
export function sampleTracks(score: Score, fires: readonly Fire[], tick: number, param?: Track["param"]): TrackValue[] {
  const cues = new Map(score.cues.map((c) => [c.id, c]));
  const segs = new Map<string, Segment>();
  const base = new Map(score.tracks.map((t) => [t.id, t.base]));
  for (const f of [...fires].filter((f) => f.tick <= tick).sort((a, b) => a.tick - b.tick || a.seq - b.seq))
    for (const change of cues.get(f.cueId)?.changes ?? [])
      segs.set(change.trackId, { t0: f.tick, from: valueAt(base.get(change.trackId) ?? 0, segs.get(change.trackId), f.tick), change });
  return score.tracks.filter((t) => !param || t.param === param).sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((t) => ({ trackId: t.id, target: t.target, param: t.param, value: valueAt(t.base, segs.get(t.id), tick) }));
}

/** S10's data interface: gain values at a tick, by track and target. */
export function gainAt(score: Score, fires: readonly Fire[], tick: number): TrackValue[] {
  return sampleTracks(score, fires, tick, "gain");
}

export class Playback {
  tick = 0;
  pass = 0;
  playing = false;
  held: string | null = null;
  fires: Fire[] = [];
  events: PlaybackEvent[] = [];
  /** Samples captured as project time passes the requested ticks, keyed `${pass}@${tick}`. */
  samples = new Map<string, TrackValue[]>();
  private seq = 0;
  private inside = new Set<string>();
  private readonly timed: Cue[];
  private readonly manual: Cue[];
  private readonly zoneCues: Cue[];

  constructor(readonly score: Score, private readonly sampleTicks: readonly number[] = [], private readonly cueEnabled: (cue: Cue) => boolean = () => true) {
    const at = (c: Cue) => (c.trigger.type === "zone-entry" ? 0 : c.trigger.at);
    const sorted = [...score.cues].sort((a, b) => compareCues({ tick: at(a), cue: a }, { tick: at(b), cue: b }));
    this.timed = sorted.filter((c) => c.trigger.type !== "zone-entry");
    this.manual = this.timed.filter((c) => c.trigger.type === "manual");
    this.zoneCues = sorted.filter((c) => c.trigger.type === "zone-entry");
  }

  private fired(id: string) { return this.fires.some((f) => f.cueId === id); }
  private fire(cue: Cue, tick: number) {
    this.fires.push({ cueId: cue.id, tick, seq: ++this.seq, pass: this.pass });
    this.events.push({ type: "cue", cueId: cue.id, tick, pass: this.pass });
  }
  private covered(from: number, to: number) {
    for (const s of this.sampleTicks) if (s >= from && s < to) this.samples.set(`${this.pass}@${s}`, this.sample(s));
  }

  sample(tick = this.tick): TrackValue[] { return sampleTracks(this.score, this.fires, tick); }

  /**
   * Move project time forward by up to `ticks` while playing. Stops early at a
   * manual hold, at the end of the score, or at `until` (a logged input's place).
   * Returns the ticks consumed.
   */
  advance(ticks: number, until?: { pass: number; tick: number }): number {
    let remaining = ticks;
    const start = remaining;
    while (remaining > 0 && this.playing && !this.held) {
      const loop = this.score.loop && this.tick < this.score.loop.end ? this.score.loop : null;
      let limit = loop ? loop.end : this.score.durationTicks;
      if (until && until.pass === this.pass && until.tick >= this.tick) limit = Math.min(limit, until.tick);
      const stepEnd = Math.min(this.tick + remaining, limit);
      for (const cue of this.timed) {
        const at = (cue.trigger as { at: number }).at;
        if (at < this.tick || at >= stepEnd || this.fired(cue.id) || !this.cueEnabled(cue)) continue;
        if (cue.trigger.type === "manual") {
          this.covered(this.tick, at);
          remaining -= at - this.tick;
          this.tick = at;
          this.held = cue.id;
          this.events.push({ type: "hold", cueId: cue.id, tick: at, pass: this.pass });
          return start - remaining;
        }
        this.fire(cue, at);
      }
      this.covered(this.tick, stepEnd);
      remaining -= stepEnd - this.tick;
      this.tick = stepEnd;
      if (loop && this.tick === loop.end) {
        this.fires = this.fires.filter((f) => f.tick < loop.start || f.tick >= loop.end);
        this.tick = loop.start;
        this.pass++;
        this.events.push({ type: "loop", tick: loop.start, pass: this.pass });
      } else if (this.tick >= this.score.durationTicks) {
        this.playing = false;
        this.events.push({ type: "end", tick: this.tick, pass: this.pass });
      } else if (until && this.tick === until.tick && until.pass === this.pass) break;
    }
    return start - remaining;
  }

  apply(input: Input) {
    switch (input.kind) {
      case "play": this.playing = true; return;
      case "pause": this.playing = false; return;
      case "go": {
        const held = this.held && this.manual.find((c) => c.id === this.held && this.cueEnabled(c));
        if (held) { this.held = null; this.fire(held, this.tick); return; }
        const next = this.manual.find((c) => (c.trigger as { at: number }).at <= this.tick && !this.fired(c.id) && this.cueEnabled(c));
        if (next) this.fire(next, this.tick);
        else this.events.push({ type: "ignored", input: "go", tick: this.tick, pass: this.pass, reason: "No manual cue is waiting" });
        return;
      }
      case "presence": {
        const now = new Set(input.zoneIds);
        const entered = new Set(Array.from(now).filter((z) => !this.inside.has(z)));
        this.inside = now;
        for (const cue of this.zoneCues) {
          const t = cue.trigger as Extract<Cue["trigger"], { type: "zone-entry" }>;
          if (!entered.has(t.zoneId) || this.tick < t.after || !this.cueEnabled(cue)) continue;
          if (t.rearm === "once" && this.fired(cue.id)) continue;
          this.fire(cue, this.tick);
        }
        return;
      }
      case "seek": {
        const to = input.to;
        if (!Number.isSafeInteger(to) || to < 0 || to > this.score.durationTicks) throw new RangeError("Seek outside the score");
        this.events.push({ type: "seek", from: this.tick, to, pass: this.pass });
        this.fires = this.fires.filter((f) => f.tick < to);
        for (const cue of this.timed)
          if (cue.trigger.type === "time" && cue.trigger.at < to && !this.fired(cue.id) && this.cueEnabled(cue))
            this.fires.push({ cueId: cue.id, tick: cue.trigger.at, seq: ++this.seq, pass: this.pass, chased: true });
        this.tick = to;
        this.held = null;
        return;
      }
    }
  }
}

/** Live capture: each input is logged with its project position before it applies. */
export class Recorder {
  readonly log: LoggedInput[] = [];
  constructor(readonly playback: Playback, private readonly wallClock?: () => number) {}
  input(input: Input) {
    this.log.push({ seq: this.log.length + 1, pass: this.playback.pass, tick: this.playback.tick, input, ...(this.wallClock ? { wallMs: this.wallClock() } : {}) });
    this.playback.apply(input);
  }
}
