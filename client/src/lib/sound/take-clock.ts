/**
 * Take playback scheduler (#387 synchronisation). One clock drives both the
 * audible and the silent preview: either an AudioContext's `currentTime` or,
 * when there is no audio, the page clock. Positions are integer sample counts
 * at the output rate, anchored to the clock reading taken when playback
 * starts, so a cue's start time is always
 *
 *   when = anchorTime + (sample(cueTick) − anchorSample) / sampleRate
 *
 * computed from absolute ticks, never by summing block durations. Loop
 * passes are unwrapped onto one absolute tick line, so five loops drift by
 * exactly as much as one: zero samples.
 *
 * The cue rules are the transport's (shared/sound/timing.ts), which follows
 * S09's: half-open windows, no late one-shots after a seek, loop passes rearm.
 */
import type { LoopPolicy, TimeBase } from "@shared/sound/ports";
import {
  CueTransport,
  sampleToTick,
  tickToSample,
  type Cue,
} from "@shared/sound/timing";

export interface ClockSource {
  /** Seconds on a monotonic clock: AudioContext.currentTime or page time. */
  now(): number;
}

/** Where scheduled starts and stops go. The silent preview passes a sink that only records. */
export interface VoiceSink {
  start(
    emitterId: string,
    cueId: string,
    when: number,
    offsetFrames: number,
  ): void;
  stop(emitterId: string, when: number): void;
}

export type StemAvailability = number | "pending" | "missing";

export type ScheduleEntry =
  | {
      type: "start";
      emitterId: string;
      cueId: string;
      pass: number;
      sample: number;
      offsetFrames: number;
      when: number;
    }
  | { type: "stop"; emitterId: string; sample: number; when: number }
  | {
      type: "skip";
      emitterId: string;
      cueId: string;
      reason: "missing" | "ended";
    }
  | { type: "wait"; emitterId: string; cueId: string; reason: "decoding" };

/** A cue to sound, in transport terms; its absolute tick is derived from the current anchor. */
interface Armed {
  emitterId: string;
  cueId: string;
  pass: number;
  tick: number;
  kind: Cue["kind"];
}

export class TakeScheduler {
  readonly log: ScheduleEntry[] = [];
  private readonly transport: CueTransport;
  private readonly cues: Map<string, Cue>;
  private anchorTime = 0;
  private anchorTick = 0;
  private anchorPass = 0;
  private playing = false;
  private intent: string | null = null;
  /** Ticks the transport has been advanced to, on the absolute line. */
  private scheduledTo = 0;
  private active = new Map<string, Armed>();
  private pending = new Map<string, Armed>();
  private stems: Map<string, StemAvailability>;

  constructor(
    private readonly options: {
      cues: Cue[];
      loop?: LoopPolicy | null;
      timeBase: TimeBase;
      sampleRate: number;
      clock: ClockSource;
      sink: VoiceSink;
      stems: Record<string, StemAvailability>;
      /** How far ahead of the clock cues are scheduled, in seconds. */
      lookahead?: number;
    },
  ) {
    this.transport = new CueTransport(options.cues, options.loop ?? null);
    this.cues = new Map(options.cues.map((c) => [c.id, c]));
    this.stems = new Map(Object.entries(options.stems));
  }

  private get loopLength() {
    const l = this.options.loop;
    return l && this.anchorTick < l.endTick ? l.endTick - l.startTick : 0;
  }
  private sample(absTick: number) {
    return tickToSample(
      absTick,
      this.options.timeBase,
      this.options.sampleRate,
    );
  }
  private whenOf(absTick: number) {
    return (
      this.anchorTime +
      (this.sample(absTick) - this.sample(this.anchorTick)) /
        this.options.sampleRate
    );
  }
  /** Absolute tick for a transport tick in a loop pass. */
  private abs(tick: number, pass: number) {
    return tick + (pass - this.anchorPass) * this.loopLength;
  }
  /** Transport tick and pass for an absolute tick. */
  private wrap(absTick: number) {
    const l = this.options.loop;
    const len = this.loopLength;
    if (!l || !len || absTick < l.endTick)
      return { tick: absTick, pass: this.anchorPass };
    const extra = Math.floor((absTick - l.startTick) / len);
    return { tick: absTick - extra * len, pass: this.anchorPass + extra };
  }

  get isPlaying() {
    return this.playing;
  }

  /** The playback position as an integer sample count on the absolute line. */
  positionSample(): number {
    if (!this.playing) return this.sample(this.anchorTick);
    const elapsed = Math.round(
      (this.options.clock.now() - this.anchorTime) * this.options.sampleRate,
    );
    return this.sample(this.anchorTick) + Math.max(0, elapsed);
  }
  /** The playback position in transport ticks, with its loop pass. */
  position() {
    return this.wrap(
      sampleToTick(
        this.positionSample(),
        this.options.timeBase,
        this.options.sampleRate,
      ),
    );
  }

  /**
   * Starts playback for one user intent. A second play while playing (a
   * double click, or a key and a click for the same press) schedules nothing.
   */
  play(intent: string): "started" | "duplicate" {
    if (this.playing) return "duplicate";
    if (this.intent === intent) return "duplicate";
    this.intent = intent;
    this.playing = true;
    this.anchorTime = this.options.clock.now();
    this.anchorTick = this.transport.tick;
    this.anchorPass = this.transport.loopPass;
    this.scheduledTo = this.anchorTick;
    this.transport.play();
    // Sources that should already be sounding (after a seek or a pause) rejoin
    // part-way in, once per emitter; a pending decode keeps its own cue.
    const rejoin = new Map<string, Armed>();
    for (const a of this.sustainedAt(this.anchorTick))
      rejoin.set(a.emitterId, a);
    this.pending.forEach((a, id) => rejoin.set(id, a));
    this.pending.clear();
    rejoin.forEach((a) => this.join(a));
    this.pump();
    return "started";
  }

  /** Schedules every cue up to the clock plus the lookahead. Call from the display loop. */
  pump() {
    if (!this.playing) return;
    const ahead = Math.round(
      (this.options.lookahead ?? 0.1) * this.options.sampleRate,
    );
    const target = sampleToTick(
      this.positionSample() + ahead,
      this.options.timeBase,
      this.options.sampleRate,
    );
    if (target <= this.scheduledTo) return;
    for (const f of this.transport.advance(target - this.scheduledTo)) {
      const cue = this.cues.get(f.cueId)!;
      this.arm({
        emitterId: f.emitterId,
        cueId: f.cueId,
        pass: f.pass,
        tick: f.tick,
        kind: cue.kind,
      });
    }
    this.scheduledTo = target;
  }

  private arm(a: Armed) {
    const stem = this.stems.get(a.emitterId) ?? "missing";
    if (stem === "missing")
      return void this.log.push({
        type: "skip",
        emitterId: a.emitterId,
        cueId: a.cueId,
        reason: "missing",
      });
    if (stem === "pending") {
      this.pending.set(a.emitterId, a);
      return void this.log.push({
        type: "wait",
        emitterId: a.emitterId,
        cueId: a.cueId,
        reason: "decoding",
      });
    }
    const absTick = this.abs(a.tick, a.pass);
    const sample = this.sample(absTick);
    this.active.set(a.emitterId, a);
    this.log.push({
      type: "start",
      emitterId: a.emitterId,
      cueId: a.cueId,
      pass: a.pass,
      sample,
      offsetFrames: 0,
      when: this.whenOf(absTick),
    });
    this.options.sink.start(a.emitterId, a.cueId, this.whenOf(absTick), 0);
  }

  /** Starts a source whose cue already passed, at its offset into the buffer, or skips it if it has ended. */
  private join(a: Armed) {
    const stem = this.stems.get(a.emitterId) ?? "missing";
    if (stem === "missing")
      return void this.log.push({
        type: "skip",
        emitterId: a.emitterId,
        cueId: a.cueId,
        reason: "missing",
      });
    if (stem === "pending") {
      this.pending.set(a.emitterId, a);
      return void this.log.push({
        type: "wait",
        emitterId: a.emitterId,
        cueId: a.cueId,
        reason: "decoding",
      });
    }
    const now = this.positionSample();
    const cueSample = this.sample(Math.max(0, this.abs(a.tick, a.pass)));
    if (cueSample > now) return this.arm(a);
    const offsetFrames = now - cueSample;
    if (offsetFrames >= stem)
      return void this.log.push({
        type: "skip",
        emitterId: a.emitterId,
        cueId: a.cueId,
        reason: "ended",
      });
    const when = this.options.clock.now();
    this.active.set(a.emitterId, a);
    this.log.push({
      type: "start",
      emitterId: a.emitterId,
      cueId: a.cueId,
      pass: a.pass,
      sample: now,
      offsetFrames,
      when,
    });
    this.options.sink.start(a.emitterId, a.cueId, when, offsetFrames);
  }

  /** A stem finished decoding. If its cue already fired it joins at the intended offset; while paused it waits for play. */
  decoded(emitterId: string, frames: number) {
    this.stems.set(emitterId, frames);
    const a = this.pending.get(emitterId);
    if (!a || !this.playing) return;
    this.pending.delete(emitterId);
    this.join(a);
  }

  private sustainedAt(tick: number): Armed[] {
    return this.options.cues
      .filter(
        (c) =>
          c.kind === "start" && c.tick < tick && !this.active.has(c.emitterId),
      )
      .map((c) => ({
        emitterId: c.emitterId,
        cueId: c.id,
        pass: this.anchorPass,
        tick: c.tick,
        kind: c.kind,
      }));
  }

  private stopAll(sample: number, when: number) {
    for (const emitterId of Array.from(this.active.keys()).sort()) {
      this.log.push({ type: "stop", emitterId, sample, when });
      this.options.sink.stop(emitterId, when);
    }
    this.active.clear();
  }

  /** Pauses at the clock's position. Scheduled-but-unstarted cues are cancelled and rearmed. */
  pause() {
    if (!this.playing) return this.position();
    const sample = this.positionSample();
    const absTick = sampleToTick(
      sample,
      this.options.timeBase,
      this.options.sampleRate,
    );
    this.stopAll(sample, this.options.clock.now());
    const at = this.wrap(absTick);
    this.transport.pause();
    this.transport.seek(at.tick);
    this.playing = false;
    this.intent = null;
    // Pending decodes keep their cue (tick and pass); they rejoin from the new anchor on play.
    this.anchorTick = at.tick;
    return at;
  }

  /** Moves the playhead. Nothing fires; sustained sources rejoin at the new position. */
  seek(tick: number) {
    const was = this.playing;
    if (was) this.pause();
    this.stopAll(this.sample(this.anchorTick), this.options.clock.now());
    this.pending.clear();
    this.transport.seek(tick);
    this.anchorTick = tick;
    if (was) this.play(`seek:${tick}:${this.log.length}`);
  }
}
