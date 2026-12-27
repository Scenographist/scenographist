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
import type { Emitter, PlacedEmitter } from "@shared/sound/layout";
import { dbToGain, type ListenerPose } from "@shared/sound/listener";
import { audibility, MIN_RAMP_SECONDS, planRamp, rampValue, type GainRamp } from "@shared/sound/mix";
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
  source: SourceLike;
  gain: GainLike;
  panner: PannerLike | null;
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

  setPosition(emitterId: string, p: Vec3) {
    const v = this.voices.get(emitterId);
    if (!v?.panner || this.disposed) return;
    const now = this.ctx.currentTime;
    v.panner.positionX.setValueAtTime(p.x, now);
    v.panner.positionY.setValueAtTime(p.y, now);
    v.panner.positionZ.setValueAtTime(p.z, now);
  }

  /** Stops every source, disconnects every node and closes the context. Safe to call twice. */
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.voices.forEach((v) => {
      try {
        v.source.stop();
      } catch {
        // A source that never started throws on stop; it holds nothing.
      }
      v.source.disconnect();
      v.gain.disconnect();
      v.panner?.disconnect();
    });
    this.voices.clear();
    this.monitor.disconnect();
    this.limiter.forEach((n) => n.disconnect());
    await this.ctx.close();
  }
}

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
  stems: (emitter: Emitter) => ResolvedStem | null;
  listener: ListenerPose;
  loop?: boolean;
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
    const stem = options.stems(emitter);
    const p = placed.get(emitter.id);
    if (!stem || !p || p.state === "anchor_missing") continue;
    const buffer = ctx.createBuffer(
      stem.channels,
      stem.frames,
      stem.sampleRate,
    );
    stem.samples.forEach((data, c) => buffer.copyToChannel(data, c));
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = options.loop ?? false;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(gain);
    let panner: PannerLike | null = null;
    if (emitter.kind === "point" && p.state === "placed") {
      panner = ctx.createPanner();
      panner.panningModel = MONITOR_OPTIONS[options.mode].panningModel;
      panner.distanceModel = "inverse";
      panner.refDistance = emitter.distance.refDistanceM;
      panner.maxDistance = emitter.distance.maxDistanceM;
      panner.rolloffFactor = emitter.distance.rolloff;
      panner.positionX.value = p.position.x;
      panner.positionY.value = p.position.y;
      panner.positionZ.value = p.position.z;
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
  // Fade every voice in from silence, then start them together.
  preview.setSolo([]);
  const at = ctx.currentTime;
  voices.forEach((v) => v.source.start(at, 0));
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
