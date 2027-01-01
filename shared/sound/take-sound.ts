/**
 * Frozen-take sound (#387, continuation). Binds the sound panel to one
 * authorised project and one frozen take, resolves each stem through the
 * release adapter, and turns S09's cue log (shared/playback) into sound cue
 * fires and sample offsets.
 *
 * - The sound extension is read only from the take's frozen snapshot, never
 *   the live scene. A take of another project is refused before any stem is
 *   read.
 * - One stem that cannot play never blocks the rest: its emitter is listed
 *   with its own state and next action, and the silent preview stays usable.
 * - Time comes from S09: TICKS_PER_SECOND and its rational frame rates. This
 *   module converts; it never keeps its own clock.
 */
import type { Fire } from "../playback/engine";
import type { FrameRate } from "../playback/ticks";
import { TICKS_PER_SECOND } from "../playback/ticks";
import type { Scene } from "../scene";
import {
  placeEmitters,
  soundLayoutOf,
  stemsOf,
  soundscapeStatus,
  type Emitter,
  type PlacedEmitter,
  type SoundLayout,
} from "./layout";
import type {
  AssetAuthority,
  AssetBytes,
  ReleasedAssetReference,
  StemReference,
  TakeIdentity,
  TimeBase,
} from "./ports";
import {
  normaliseRate,
  resolveStem,
  type ResolvedStem,
  type StemState,
} from "./stems";
import { tickToSample, type Cue, type Fired } from "./timing";

/** S09's time base in the sound module's terms. */
export function s09TimeBase(rate: FrameRate): TimeBase {
  return {
    ticksPerSecond: TICKS_PER_SECOND,
    frameRate: { numerator: rate.num, denominator: rate.den },
  };
}

/**
 * The release adapter: S05's lookup from a layout's stem reference to the
 * released asset record of that version in one project. Null when no such
 * version was ever recorded.
 */
export interface ReleaseAdapter {
  lookup(
    projectId: string,
    stem: StemReference,
  ): Promise<ReleasedAssetReference | null>;
}

/** A frozen take as the panel receives it: identity, owning project and snapshot. */
export interface FrozenTake {
  identity: TakeIdentity;
  projectId: string;
  snapshot: Pick<Scene, "settings" | "objects">;
}

export type EmitterSound =
  /** `stems` holds every recording of a scatter source, in its order; `stem` is the first. */
  | { state: "ready"; stem: ResolvedStem; stems?: ResolvedStem[] }
  | { state: "pending_release"; message: string; action: string }
  | {
      state: "unavailable";
      /** `read_failed`: the release or the file could not be asked for, so trying again may help. */
      stemState: Exclude<StemState["state"], "ready"> | "read_failed";
      message: string;
      action: string;
    };

export type TakeSound =
  | { state: "refused"; message: string }
  | { state: "no_sound"; take: TakeIdentity; message: string }
  | { state: "invalid"; take: TakeIdentity; message: string; issues: string[] }
  | {
      state: "bound";
      projectId: string;
      take: TakeIdentity;
      layout: SoundLayout;
      placed: PlacedEmitter[];
      emitters: Record<string, EmitterSound>;
      /** Emitters that will actually sound. Empty means the preview is silent, not broken. */
      playable: string[];
      status: ReturnType<typeof soundscapeStatus>;
    };

const ACTION = {
  pending:
    "Release this stem version in the project's assets, then reopen the take.",
  retry: "Check the connection and try again.",
  missing: "Choose a released stem for this source and freeze a new take.",
} as const;

/**
 * Loads the sound extension of one frozen take for one project. Stems are
 * resolved one at a time; a failure is recorded against its emitter and the
 * rest continue.
 */
export async function loadTakeSound(input: {
  actorId: string;
  projectId: string;
  take: FrozenTake;
  releases: ReleaseAdapter;
  authority: AssetAuthority;
  bytes: AssetBytes;
}): Promise<TakeSound> {
  const { take } = input;
  if (take.projectId !== input.projectId)
    return {
      state: "refused",
      message:
        "This take belongs to another project. Open it from that project.",
    };
  const layout = soundLayoutOf(take.snapshot);
  if (layout.state === "absent")
    return {
      state: "no_sound",
      take: take.identity,
      message: "This take has no sound layout.",
    };
  if (layout.state === "invalid")
    return {
      state: "invalid",
      take: take.identity,
      message: "The take's sound layout cannot be read; nothing will play.",
      issues: layout.issues,
    };

  const emitters: Record<string, EmitterSound> = {};
  const cache = new Map<string, EmitterSound>();
  for (const e of layout.layout.emitters) {
    const all: EmitterSound[] = [];
    for (const stem of stemsOf(e)) {
      const key = `${stem.assetId}@${stem.version}#${stem.sha256}`;
      let sound = cache.get(key);
      if (!sound) {
        // One failed request must not silence the other sources.
        sound = await resolveOne(input, e, stem).catch((): EmitterSound => ({
          state: "unavailable",
          stemState: "read_failed",
          message: `${e.name}: its sound could not be loaded.`,
          action: ACTION.retry,
        }));
        cache.set(key, sound);
      }
      all.push(sound);
    }
    // Every recording must play, or the calls would not be the frozen ones.
    emitters[e.id] = all.find((s) => s.state !== "ready") ??
      (e.kind === "scatter"
        ? { ...(all[0] as Extract<EmitterSound, { state: "ready" }>), stems: all.flatMap((s) => (s.state === "ready" ? [s.stem] : [])) }
        : all[0]);
  }
  const placed = placeEmitters(layout.layout, take.snapshot.objects);
  const anchored = new Set(
    placed.filter((p) => p.state !== "anchor_missing").map((p) => p.emitterId),
  );
  const playable = layout.layout.emitters
    .filter(
      (e) => !e.muted && emitters[e.id].state === "ready" && anchored.has(e.id),
    )
    .map((e) => e.id)
    .sort();
  const status = soundscapeStatus(
    layout,
    (e) => emitters[e.id]?.state === "ready" && anchored.has(e.id),
  );
  return {
    state: "bound",
    projectId: input.projectId,
    take: take.identity,
    layout: layout.layout,
    placed,
    emitters,
    playable,
    status,
  };
}

async function resolveOne(
  input: {
    actorId: string;
    projectId: string;
    releases: ReleaseAdapter;
    authority: AssetAuthority;
    bytes: AssetBytes;
  },
  e: Emitter,
  stem: StemReference,
): Promise<EmitterSound> {
  const released = await input.releases.lookup(input.projectId, stem);
  if (!released)
    return {
      state: "unavailable",
      stemState: "invalid_reference",
      message: `${e.name}: no released stem ${stem.assetId} v${stem.version}.`,
      action: ACTION.missing,
    };
  if (released.sha256 !== stem.sha256)
    return {
      state: "unavailable",
      stemState: "digest_mismatch",
      message: `${e.name}: the released stem differs from the one frozen in this take.`,
      action: ACTION.missing,
    };
  const state = await resolveStem(
    { actorId: input.actorId, projectId: input.projectId, reference: released },
    input.authority,
    input.bytes,
  );
  if (state.state === "ready") return { state: "ready", stem: state.stem };
  if (state.state === "unauthorized" && state.reason === "version_not_released")
    return {
      state: "pending_release",
      message: `${e.name}: waiting for stem ${stem.assetId} v${stem.version} to be released.`,
      action: ACTION.pending,
    };
  return {
    state: "unavailable",
    stemState: state.state,
    message: `${e.name}: ${state.action}`,
    action: state.action,
  };
}

/** A sound cue bound to an S09 score cue by stable ID. */
export interface SoundCueBinding {
  /** S09 score cue ID. */
  cueId: string;
  emitterId: string;
  kind: Cue["kind"];
}

/**
 * S09's fire log as sound fires. Only dispatched fires count: chased fires
 * (state reconstructed after a seek) never start a one-shot late. Unbound
 * cues are lighting or other targets and are ignored.
 */
export function soundFiresFromPlayback(
  fires: readonly Fire[],
  bindings: readonly SoundCueBinding[],
): Fired[] {
  const byCue = new Map(bindings.map((b) => [b.cueId, b]));
  return fires
    .filter((f) => !f.chased && byCue.has(f.cueId))
    .slice()
    .sort((a, b) => a.pass - b.pass || a.tick - b.tick || a.seq - b.seq)
    .map((f) => ({
      cueId: f.cueId,
      emitterId: byCue.get(f.cueId)!.emitterId,
      tick: f.tick,
      pass: f.pass,
    }));
}

/** Sustained (`start`) bindings that are sounding at a tick after S09 chased a seek. */
export function sustainedAfterSeek(
  fires: readonly Fire[],
  bindings: readonly SoundCueBinding[],
  tick: number,
): string[] {
  const starts = new Map(
    bindings
      .filter((b) => b.kind === "start")
      .map((b) => [b.cueId, b.emitterId]),
  );
  return Array.from(
    new Set(
      fires
        .filter((f) => f.tick <= tick && starts.has(f.cueId))
        .map((f) => starts.get(f.cueId)!),
    ),
  ).sort();
}

/** Each sound fire's exact sample offset at the output rate. */
export function fireSamples(
  fires: readonly Fired[],
  timeBase: TimeBase,
  sampleRate: number,
) {
  return fires.map((f) => ({
    ...f,
    sample: tickToSample(f.tick, timeBase, sampleRate),
  }));
}

/**
 * A stem whose rate differs from the output keeps playing, through an exact
 * rational conversion, and says what would remove the conversion.
 */
export function rateNotice(stemRate: number, outputRate: number) {
  if (stemRate === outputRate) return null;
  const { ratio } = normaliseRate(stemRate, outputRate);
  return {
    ratio,
    message: `Stem at ${stemRate} Hz plays at ${outputRate} Hz through a ${ratio.numerator}/${ratio.denominator} rate conversion.`,
    action: `Release a ${outputRate} Hz version of this stem to play it without conversion.`,
  };
}
