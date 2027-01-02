/**
 * Stem identity (#387). A stem is a released S05 asset version bound to the
 * SHA-256 of its bytes. Order matters and is the point of this file:
 *
 *   1. the reference must parse and belong to the requesting project;
 *   2. S05's authority must allow this actor to read this version;
 *   3. the bytes must exist;
 *   4. the bytes must hash to the reference's digest;
 *   5. only then is the WAV header read, and samples decoded on request.
 *
 * A store for listening may hand out a small copy instead of steps 3 to 5
 * (#1209). Such a stem says so, and an export refuses it.
 *
 * A failure at any step returns a state with a next action. Nothing that
 * failed a step can reach playback, because only the "ready" state carries
 * samples.
 */
import { sha256Hex } from "../export/take-publication";
import { decodeProxy } from "./proxy";
import {
  releasedAssetReferenceSchema,
  type AssetAuthority,
  type AssetBytes,
  type ReleasedAssetReference,
  type StemReference,
} from "./ports";
import {
  CHANNEL_ORDER,
  readWavInfo,
  readWavSamples,
  type ChannelLayout,
  type WavProblem,
} from "./wav";

export interface ResolvedStem {
  reference: ReleasedAssetReference;
  /** The content digest the bytes were checked against. Of a copy, the digest of the sound it was made from. */
  digest: string;
  sampleRate: number;
  channels: number;
  layout: ChannelLayout;
  channelOrder: readonly string[];
  /** Duration as an exact pair: frames at sampleRate. Seconds are only ever derived for display. */
  frames: number;
  encoding: "pcm-int" | "pcm-float";
  bitsPerSample: number;
  /** Deinterleaved samples in [-1, 1], one array per channel. */
  samples: Float32Array[];
  /** The small copy for listening. Its rate and frames are the copy's own. */
  copy?: true;
}

export type StemState =
  | { state: "ready"; stem: ResolvedStem }
  | { state: "invalid_reference"; action: string }
  | { state: "unauthorized"; reason: string; action: string }
  | { state: "missing_bytes"; action: string }
  | {
      state: "digest_mismatch";
      expected: string;
      actual: string;
      action: string;
    }
  | {
      state: "unsupported_audio";
      problem: WavProblem | "unsupported_channels";
      action: string;
    };

export interface StemRequest {
  actorId: string;
  projectId: string;
  reference: unknown;
}

const UNSUPPORTED_ACTION: Record<WavProblem | "unsupported_channels", string> =
  {
    not_wav: "Release the stem as a PCM WAV file.",
    no_format: "Re-export the stem: the WAV file has no format chunk.",
    no_data: "Re-export the stem: the WAV file has no audio data.",
    unsupported_encoding:
      "Release the stem as 16-, 24- or 32-bit integer PCM, or 32-bit float.",
    unsupported_sample_rate:
      "Release the stem at a standard rate such as 44100 or 48000 Hz.",
    truncated: "Upload the stem again: the WAV file is cut short.",
    unsupported_channels:
      "Release the stem as mono or stereo: other channel counts have no layout here yet.",
  };

const AUTHORITY_ACTION = {
  not_project_member: "Ask a project owner for access to this project.",
  version_not_released: "Release this version of the asset before placing it.",
  asset_not_found: "Choose a released asset from this project.",
} as const;

/** Channel count to the layouts a spatial emitter supports. */
export function channelLayout(channels: number): ChannelLayout | null {
  return channels === 1 ? "mono" : channels === 2 ? "stereo" : null;
}

/**
 * Sample-rate normalisation is metadata only: the stored rate is kept, and the
 * ratio to the playback rate is returned for the resampler. The bytes are not touched.
 */
export function normaliseRate(sourceRate: number, playbackRate: number) {
  if (
    !Number.isInteger(sourceRate) ||
    !Number.isInteger(playbackRate) ||
    sourceRate < 1 ||
    playbackRate < 1
  )
    throw new RangeError("Sample rates must be positive integers");
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const g = gcd(sourceRate, playbackRate);
  return {
    sourceRate,
    playbackRate,
    ratio: { numerator: playbackRate / g, denominator: sourceRate / g },
  };
}

/** Frames at a rate, as exact whole and remainder parts. */
export function duration(frames: number, sampleRate: number) {
  return {
    frames,
    sampleRate,
    wholeSeconds: Math.floor(frames / sampleRate),
    remainderFrames: frames % sampleRate,
  };
}

export async function resolveStem(
  request: StemRequest,
  authority: AssetAuthority,
  store: AssetBytes,
): Promise<StemState> {
  const parsed = releasedAssetReferenceSchema.safeParse(request.reference);
  if (!parsed.success)
    return {
      state: "invalid_reference",
      action: "Choose the stem again from the project's released assets.",
    };
  const reference = parsed.data;
  if (reference.projectId !== request.projectId)
    return {
      state: "unauthorized",
      reason: "other_project",
      action: "Use a stem released in this project.",
    };
  const decision = await authority.decide({
    actorId: request.actorId,
    projectId: reference.projectId,
    assetId: reference.assetId,
    version: reference.version,
  });
  if (!decision.allowed)
    return {
      state: "unauthorized",
      reason: decision.reason,
      action: AUTHORITY_ACTION[decision.reason],
    };
  const copy = await store.preview?.(reference.assetId, reference.version);
  // The digest of the WAV cannot be checked against a copy. The server says which
  // sound it made it from; anything else is not used, and the WAV itself decides.
  const small = copy && copy.sha256 === reference.sha256 ? decodeProxy(copy.bytes) : null;
  const shape = small && channelLayout(small.samples.length);
  if (small && shape)
    return {
      state: "ready",
      stem: {
        reference,
        digest: reference.sha256,
        sampleRate: small.sampleRate,
        channels: small.samples.length,
        layout: shape,
        channelOrder: CHANNEL_ORDER[shape],
        frames: small.frames,
        encoding: "pcm-int",
        bitsPerSample: 16,
        samples: small.samples,
        copy: true,
      },
    };
  const bytes = await store.read(reference.assetId, reference.version);
  if (!bytes || bytes.byteLength === 0)
    return {
      state: "missing_bytes",
      action:
        "The released file is not in storage. Upload this version again, or choose another stem.",
    };
  const actual = await sha256Hex(bytes);
  if (actual !== reference.sha256)
    return {
      state: "digest_mismatch",
      expected: reference.sha256,
      actual,
      action:
        "These bytes are not the released stem. Release the asset again; it will not play until it matches.",
    };
  const info = readWavInfo(bytes);
  if ("problem" in info)
    return {
      state: "unsupported_audio",
      problem: info.problem,
      action: UNSUPPORTED_ACTION[info.problem],
    };
  const layout = channelLayout(info.channels);
  if (!layout)
    return {
      state: "unsupported_audio",
      problem: "unsupported_channels",
      action: UNSUPPORTED_ACTION.unsupported_channels,
    };
  return {
    state: "ready",
    stem: {
      reference,
      digest: actual,
      sampleRate: info.sampleRate,
      channels: info.channels,
      layout,
      channelOrder: CHANNEL_ORDER[layout],
      frames: info.frames,
      encoding: info.encoding,
      bitsPerSample: info.bitsPerSample,
      samples: readWavSamples(bytes, info),
    },
  };
}

/** A layout's stem reference matches a resolved stem only when asset, version and digest all agree. */
export function sameStem(
  a: StemReference,
  b: ReleasedAssetReference | StemReference,
) {
  return (
    a.assetId === b.assetId && a.version === b.version && a.sha256 === b.sha256
  );
}
