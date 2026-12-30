/**
 * Native browser preview for spatial sound (#387). A Web Audio graph:
 *
 *   source → instance gain → (point: panner) → monitor gain → soft limiter → destination
 *
 * Every source reaches the speakers through one monitor gain. The panner is
 * configured with the same inverse distance model and limits as the offline
 * renderer (shared/sound/listener.ts). Gain changes are ramped, never stepped.
 *
 * Starting needs a user activation (a trusted click or key press), so the
 * page never makes sound on its own. When browser audio is unavailable the
 * caller gets an "unavailable" state and editing carries on silently.
 */
import type { Vec3 } from "@shared/lens/geometry";
import { LIMIT_RANGE, limiterCurve } from "@shared/sound/loudness";
import type { DistanceModel, Emitter, PlacedEmitter } from "@shared/sound/layout";
import { dbToGain, type ListenerPose } from "@shared/sound/listener";
import { audibility, MIN_RAMP_SECONDS, planRamp, rampValue, type GainRamp } from "@shared/sound/mix";
import { callPosition, callRate, scatterCalls, SCATTER_TICKS } from "@shared/sound/scatter";
import type { ResolvedStem } from "@shared/sound/stems";

export type MonitorMode = "stereo" | "headphones";

/** What each monitor option is, stated plainly. Neither has been checked on physical speakers or headphones. */
export const MONITOR_OPTIONS: Record<
  MonitorMode,
  { label: string; description: string; panningModel: "equalpower" | "HRTF" }
> = {
  stereo: {
    label: "Stereo speakers",
    description:
      "Equal-power left/right panning with distance fall-off. Not checked on physical speakers.",
    panningModel: "equalpower",
  },
  headphones: {
    label: "Headphones (generic)",
    description:
      "The browser's generic head model, not fitted to you. Not checked on physical headphones.",
    panningModel: "HRTF",
  },
};

interface Param {
  value: number;
  setValueAtTime(v: number, t: number): unknown;
  linearRampToValueAtTime(v: number, t: number): unknown;
  cancelScheduledValues(t: number): unknown;
}
interface NodeLike {
  connect(n: unknown): unknown;
  disconnect(): unknown;
}
interface GainLike extends NodeLike {
  gain: Param;
}
interface PannerLike extends NodeLike {
  panningModel: string;
  distanceModel: string;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
  positionX: Param;
  positionY: Param;
  positionZ: Param;
}
interface SourceLike extends NodeLike {
  buffer: unknown;
  loop: boolean;
  playbackRate?: { value: number };
  start(when?: number, offset?: number): unknown;
  stop(when?: number): unknown;
}
/** The subset of AudioContext the preview uses; tests pass a recording fake. */
export interface AudioContextLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: unknown;
  readonly listener: {
    positionX: Param;
    positionY: Param;
    positionZ: Param;
    forwardX: Param;
    forwardY: Param;
    forwardZ: Param;
    upX: Param;
    upY: Param;
    upZ: Param;
  };
  createGain(): GainLike;
  createPanner(): PannerLike;
  /** Absent only in test contexts that measure the mix before the limiter. */
  createWaveShaper?(): NodeLike & { curve: Float32Array | null };
  createBufferSource(): SourceLike;
  createBuffer(
    channels: number,
    frames: number,
    rate: number,
  ): { copyToChannel(data: Float32Array, channel: number): void };
  resume(): Promise<unknown>;
  close(): Promise<unknown>;
}

export type PreviewStart =
  | { state: "playing"; preview: Preview }
  | { state: "needs_activation"; message: string }
  | { state: "unavailable"; message: string };

const SILENT_PREVIEW =
  "Browser audio is unavailable here. Editing and the silent preview still work.";

function setPose(ctx: AudioContextLike, pose: ListenerPose, at: number) {
  const l = ctx.listener;
  const pairs: [Param, number][] = [
    [l.positionX, pose.position.x],
    [l.positionY, pose.position.y],
    [l.positionZ, pose.position.z],
    [l.forwardX, pose.forward.x],
    [l.forwardY, pose.forward.y],
    [l.forwardZ, pose.forward.z],
    [l.upX, pose.up.x],
    [l.upY, pose.up.y],
    [l.upZ, pose.up.z],
  ];
  for (const [p, v] of pairs) p.setValueAtTime(v, at);
}

const gainRamps = new WeakMap<Param, GainRamp>();
function ramp(param: Param, to: number, now: number) {
  // A rapid reversal starts at the scheduled gain at this absolute time, not
  // the previous target or the browser's last render-quantum value.
  const previous = gainRamps.get(param);
  const from = previous ? rampValue(previous, now) : param.value;
  const r = planRamp(from, to, now, MIN_RAMP_SECONDS);
  param.cancelScheduledValues(now);
  param.setValueAtTime(r.from, r.startTime);
  param.linearRampToValueAtTime(r.to, r.endTime);
  // AudioParam.value would insert an immediate setValueAtTime here and replace
  // the ramp's start with its target. Keep the scheduled ramp as the authority.
  gainRamps.set(param, r);
}

/** Puts the limiter after the monitor, so a loud mix bends instead of clipping. Quiet mixes pass unchanged. */
function limit(ctx: AudioContextLike, monitor: GainLike): NodeLike[] {
  if (!ctx.createWaveShaper) { monitor.connect(ctx.destination); return []; }
  const into = ctx.createGain(), shaper = ctx.createWaveShaper();
  // The curve covers inputs from −1 to 1, so the mix is scaled into it.
  into.gain.value = 1 / LIMIT_RANGE;
  shaper.curve = limiterCurve();
  monitor.connect(into);
  into.connect(shaper);
  shaper.connect(ctx.destination);
  return [into, shaper];
}

interface Voice {
  emitter: Emitter;
  /** Null for a scatter source, whose calls are in `calls`. */
  source: SourceLike | null;
  gain: GainLike;
  panner: PannerLike | null;
  calls?: ScatterVoice;
}

/** Calls are put on the audio clock this far ahead, and topped up this often, in seconds. */
export const SCATTER_AHEAD = 4, SCATTER_EVERY = 1;
type Place = Extract<PlacedEmitter, { state: "placed"; kind: "scatter" }>;
/** Schedules a scatter source's calls on the audio clock, from the same schedule the offline renderer uses. */
class ScatterVoice {
  private readonly buffers: unknown[];
  private readonly live = new Set<{ source: SourceLike; nodes: NodeLike[]; ends: number }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private done = 0;
  private started = 0;
  constructor(private readonly ctx: AudioContextLike, private readonly emitter: Extract<Emitter, { kind: "scatter" }>, public place: Place, private readonly stems: ResolvedStem[], private readonly out: GainLike, private readonly panningModel: string) {
    this.buffers = stems.map((s) => bufferOf(ctx, s));
  }
  start(at: number) {
    this.started = at;
    this.pump();
    this.timer = setInterval(() => this.pump(), SCATTER_EVERY * 1000);
  }
  private pump() {
    const now = this.ctx.currentTime, to = Math.max(this.done, Math.ceil((now + SCATTER_AHEAD - this.started) * SCATTER_TICKS));
    this.live.forEach((v) => { if (v.ends < now) { v.nodes.forEach((n) => n.disconnect()); this.live.delete(v); } });
    // A page that slept has missed these calls; they are not played late.
    const from = Math.max(this.done, Math.floor((now - this.started) * SCATTER_TICKS));
    for (const c of scatterCalls(this.emitter, from, to)) {
      const source = this.ctx.createBufferSource(), gain = this.ctx.createGain(), rate = callRate(c), when = this.started + c.tick / SCATTER_TICKS, stem = this.stems[c.stem];
      source.buffer = this.buffers[c.stem];
      if (source.playbackRate) source.playbackRate.value = rate;
      gain.gain.value = dbToGain(-c.quieter / 100);
      const panner = pannerAt(this.ctx, this.emitter.distance, callPosition(c, this.place), this.panningModel);
      source.connect(gain); gain.connect(panner); panner.connect(this.out);
      source.start(when, 0);
      this.live.add({ source, nodes: [source, gain, panner], ends: when + stem.frames / stem.sampleRate / rate + 0.1 });
    }
    this.done = to;
  }
  stop() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.live.forEach((v) => { try { v.source.stop(); } catch { /* It never started. */ } v.nodes.forEach((n) => n.disconnect()); });
    this.live.clear();
  }
}
/** Sources that play the same recording share one copy of it. */
const buffers = new WeakMap<AudioContextLike, Map<ResolvedStem, ReturnType<AudioContextLike["createBuffer"]>>>();
function bufferOf(ctx: AudioContextLike, stem: ResolvedStem) {
  const held = buffers.get(ctx) ?? new Map<ResolvedStem, ReturnType<AudioContextLike["createBuffer"]>>();
  buffers.set(ctx, held);
  const known = held.get(stem);
  if (known) return known;
  const buffer = ctx.createBuffer(stem.channels, stem.frames, stem.sampleRate);
  stem.samples.forEach((data, c) => buffer.copyToChannel(data, c));
  held.set(stem, buffer);
  return buffer;
}
function pannerAt(ctx: AudioContextLike, distance: DistanceModel, p: Vec3, panningModel: string) {
  const panner = ctx.createPanner();
  panner.panningModel = panningModel;
  panner.distanceModel = "inverse";
  panner.refDistance = distance.refDistanceM;
  panner.maxDistance = distance.maxDistanceM;
  panner.rolloffFactor = distance.rolloff;
  panner.positionX.value = p.x;
  panner.positionY.value = p.y;
  panner.positionZ.value = p.z;
  return panner;
}

export class Preview {
  private disposed = false;
  private solo = new Set<string>();
  constructor(
    private readonly ctx: AudioContextLike,
    private readonly monitor: GainLike,
    private readonly voices: Map<string, Voice>,
    public readonly mode: MonitorMode,
    private readonly limiter: NodeLike[] = [],
  ) {}

  get isDisposed() {
    return this.disposed;
  }

  private apply() {
    const now = this.ctx.currentTime;
    const emitters = Array.from(this.voices.values()).map((v) => v.emitter);
    for (const a of audibility(emitters, this.solo)) {
      const v = this.voices.get(a.emitterId)!;
      ramp(v.gain.gain, a.audible ? dbToGain(v.emitter.gainDb) : 0, now);
    }
  }

  setMuted(emitterId: string, muted: boolean) {
    const v = this.voices.get(emitterId);
    if (!v || this.disposed) return;
    v.emitter = { ...v.emitter, muted };
    this.apply();
  }

  setSolo(ids: Iterable<string>) {
    if (this.disposed) return;
    this.solo = new Set(Array.from(ids).filter((id) => this.voices.has(id)));
    this.apply();
  }

  setListener(pose: ListenerPose) {
    if (!this.disposed) setPose(this.ctx, pose, this.ctx.currentTime);
  }

  /** A moved scatter source uses its new place from the next calls it schedules. */
  setPlace(p: PlacedEmitter) {
    const v = this.voices.get(p.emitterId);
    if (p.state !== "placed" || !v || this.disposed) return;
    if (p.kind === "point") this.setPosition(p.emitterId, p.position);
    else if (v.calls) v.calls.place = p;
  }

  setPosition(emitterId: string, p: Vec3) {
    const v = this.voices.get(emitterId);
    if (!v?.panner || this.disposed) return;
    const now = this.ctx.currentTime;
    v.panner.positionX.setValueAtTime(p.x, now);
    v.panner.positionY.setValueAtTime(p.y, now);
    v.panner.positionZ.setValueAtTime(p.z, now);
  }

  /** Takes one source out before the preview starts. */
  drop(emitterId: string) {
    const v = this.voices.get(emitterId);
    v?.source?.disconnect();
    v?.gain.disconnect();
    v?.panner?.disconnect();
    this.voices.delete(emitterId);
  }

  /** Stops every source, disconnects every node and closes the context. Safe to call twice. */
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.voices.forEach((v) => {
      try {
        v.source?.stop();
      } catch {
        // A source that never started throws on stop; it holds nothing.
      }
      v.source?.disconnect();
      v.calls?.stop();
      v.gain.disconnect();
      v.panner?.disconnect();
    });
    this.voices.clear();
    this.monitor.disconnect();
    this.limiter.forEach((n) => n.disconnect());
    await this.ctx.close();
  }
}

export const UNCONFIRMED = "Nothing plays: it could not be checked that these sounds may still be used. Try again.";
/**
 * Builds and starts the preview. `activation` must be the trusted event of
 * the user's click or key press. Emitters whose stem is not ready, or whose
 * anchor is missing, are left out; the panel already says why.
 */
export async function startPreview(options: {
  activation: { isTrusted: boolean } | null;
  createContext: (() => AudioContextLike) | null;
  mode: MonitorMode;
  emitters: Emitter[];
  placed: PlacedEmitter[];
  /** One recording, or every recording of a scatter source in its order. */
  stems: (emitter: Emitter) => ResolvedStem | ResolvedStem[] | null;
  listener: ListenerPose;
  loop?: boolean;
  /**
   * Asks which sources may still play. The audio is opened first, because a
   * browser only allows that right after the click, and stays silent until the
   * answer is in. Without an answer nothing plays.
   */
  confirm?: () => Promise<(emitter: Emitter) => boolean>;
}): Promise<PreviewStart> {
  if (!options.activation?.isTrusted)
    return {
      state: "needs_activation",
      message: "Press Play preview to start sound.",
    };
  if (!options.createContext)
    return { state: "unavailable", message: SILENT_PREVIEW };
  let ctx: AudioContextLike;
  try {
    ctx = options.createContext();
  } catch {
    return { state: "unavailable", message: SILENT_PREVIEW };
  }
  const monitor = ctx.createGain();
  monitor.gain.value = 1;
  const limiter = limit(ctx, monitor);
  setPose(ctx, options.listener, ctx.currentTime);
  const placed = new Map(options.placed.map((p) => [p.emitterId, p]));
  const voices = new Map<string, Voice>();
  for (const emitter of options.emitters) {
    const found = options.stems(emitter), all = Array.isArray(found) ? found : found ? [found] : [], stem = all[0];
    const p = placed.get(emitter.id);
    if (!stem || !p || p.state === "anchor_missing") continue;
    if (emitter.kind === "scatter") {
      if (p.state !== "placed" || p.kind !== "scatter" || all.length !== emitter.stems.length) continue;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(monitor);
      voices.set(emitter.id, { emitter, source: null, gain, panner: null, calls: new ScatterVoice(ctx, emitter, p, all, gain, MONITOR_OPTIONS[options.mode].panningModel) });
      continue;
    }
    const source = ctx.createBufferSource();
    source.buffer = bufferOf(ctx, stem);
    source.loop = options.loop ?? false;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(gain);
    let panner: PannerLike | null = null;
    if (emitter.kind === "point" && p.state === "placed") {
      panner = pannerAt(ctx, emitter.distance, p.position, MONITOR_OPTIONS[options.mode].panningModel);
      gain.connect(panner);
      panner.connect(monitor);
    } else gain.connect(monitor);
    voices.set(emitter.id, { emitter, source, gain, panner });
  }
  const preview = new Preview(ctx, monitor, voices, options.mode, limiter);
  try {
    await ctx.resume();
  } catch {
    await preview.dispose();
    return { state: "unavailable", message: SILENT_PREVIEW };
  }
  if (options.confirm) {
    try {
      const may = await options.confirm();
      for (const v of Array.from(voices.values())) if (!may(v.emitter)) preview.drop(v.emitter.id);
    } catch {
      await preview.dispose();
      return { state: "unavailable", message: UNCONFIRMED };
    }
    if (!voices.size) {
      await preview.dispose();
      return { state: "unavailable", message: "None of these sounds may be played any more." };
    }
  }
  // Fade every voice in from silence, then start them together.
  preview.setSolo([]);
  const at = ctx.currentTime;
  voices.forEach((v) => { v.source?.start(at, 0); v.calls?.start(at); });
  return { state: "playing", preview };
}

/** The page's AudioContext constructor, or null where there is none. */
export function browserAudio(): (() => AudioContextLike) | null {
  const w = globalThis as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  return Ctor ? () => new Ctor() : null;
}
