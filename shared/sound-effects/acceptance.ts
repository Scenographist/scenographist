/**
 * Checks on a returned effect before it may be offered for release (#393).
 * Pure functions on numeric arrays; the tests use bounded synthetic arrays,
 * never generated audio. A result that fails any check is rejected; one that
 * passes is still only "pending release" until S05 releases it.
 */
import { sha256Hex } from "../export/take-publication";
import type { EffectKind, EffectRecipe, ModelRecord } from "./request";

/** Full scale. A sample at or beyond it is counted as clipped. */
export const CLIP_LEVEL = 1;
/** Largest jump allowed where an ambience loop wraps from its last sample to its first. */
export const LOOP_SEAM_LIMIT = 0.02;
/** Onset threshold and tolerance for one-shot alignment. */
export const ONSET_THRESHOLD = 0.01;
export const ALIGN_TOLERANCE_FRAMES = 1;

export interface EffectResult {
  modelId: string;
  buildId: string;
  weightsSha256: string;
  seed: number;
  nodeId: string;
  sampleRate: number;
  /** Deinterleaved samples. */
  samples: Float32Array[];
  /** The bytes as stored, and the digest the node reported for them. */
  bytes: Uint8Array;
  reportedSha256: string;
  /** Frames of silence the node put before the one-shot's onset. */
  preRollFrames: number;
  /** GPU seconds from the node's own record; null when it reported none. */
  gpuSeconds: number | null;
}

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export function clipping(samples: Float32Array[]) {
  let clipped = 0,
    nonFinite = 0,
    peak = 0;
  for (const ch of samples)
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i];
      if (!Number.isFinite(v)) nonFinite += 1;
      else {
        const a = Math.abs(v);
        peak = Math.max(peak, a);
        if (a >= CLIP_LEVEL) clipped += 1;
      }
    }
  return { clipped, nonFinite, peak };
}

/**
 * The discontinuity where a loop wraps: the step from last to first sample,
 * compared with the step just before it, worst channel.
 */
export function loopSeam(samples: Float32Array[]) {
  let worst = 0;
  for (const ch of samples) {
    const n = ch.length;
    if (n < 3) return Infinity;
    const wrapStep = ch[0] - ch[n - 1];
    const lastStep = ch[n - 1] - ch[n - 2];
    worst = Math.max(worst, Math.abs(wrapStep), Math.abs(wrapStep - lastStep));
  }
  return worst;
}

export function firstOnset(
  samples: Float32Array[],
  threshold = ONSET_THRESHOLD,
): number | null {
  let first: number | null = null;
  for (const ch of samples)
    for (let i = 0; i < ch.length; i++)
      if (Math.abs(ch[i]) >= threshold) {
        if (first === null || i < first) first = i;
        break;
      }
  return first;
}

/** Exact floor(tick · rate / ticksPerSecond), as #387 uses. */
export function tickSample(
  tick: number,
  ticksPerSecond: number,
  sampleRate: number,
) {
  return Number((BigInt(tick) * BigInt(sampleRate)) / BigInt(ticksPerSecond));
}

export async function validateEffect(input: {
  recipe: EffectRecipe;
  model: ModelRecord;
  nodeId: string;
  ticksPerSecond: number;
  result: EffectResult;
}): Promise<{
  state: "pending_release" | "rejected";
  checks: Check[];
  gpuSeconds: number | "unknown";
  sha256: string;
}> {
  const { recipe, model, result } = input;
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) =>
    checks.push({ name, ok, detail });
  add(
    "model",
    result.modelId === model.modelId &&
      result.buildId === model.buildId &&
      result.weightsSha256 === model.weightsSha256,
    `${result.modelId} ${result.buildId}`,
  );
  add(
    "seed",
    result.seed === recipe.seed,
    `requested ${recipe.seed}, returned ${result.seed}`,
  );
  add("node", result.nodeId === input.nodeId, `ran on ${result.nodeId}`);
  add(
    "sample rate",
    result.sampleRate === recipe.sampleRate,
    `requested ${recipe.sampleRate} Hz, returned ${result.sampleRate} Hz`,
  );
  const channels = recipe.channelLayout === "mono" ? 1 : 2;
  add(
    "channels",
    result.samples.length === channels,
    `requested ${channels}, returned ${result.samples.length}`,
  );
  const frames = result.samples[0]?.length ?? 0;
  const sameLength = result.samples.every((c) => c.length === frames);
  add(
    "duration",
    sameLength && frames === recipe.durationFrames,
    `requested ${recipe.durationFrames} frames, returned ${frames}`,
  );
  const clip = clipping(result.samples);
  add(
    "clipping",
    clip.clipped === 0 && clip.nonFinite === 0,
    `${clip.clipped} clipped, ${clip.nonFinite} non-finite, peak ${clip.peak}`,
  );
  if (recipe.kind === "ambience_loop") {
    const seam = loopSeam(result.samples);
    add(
      "loop seam",
      seam <= LOOP_SEAM_LIMIT,
      `seam ${seam} (limit ${LOOP_SEAM_LIMIT})`,
    );
  } else {
    const onset = firstOnset(result.samples);
    const error = onset === null ? null : onset - result.preRollFrames;
    const placedAt =
      tickSample(recipe.alignTick!, input.ticksPerSecond, recipe.sampleRate) -
      result.preRollFrames;
    add(
      "alignment",
      error !== null &&
        Math.abs(error) <= ALIGN_TOLERANCE_FRAMES &&
        placedAt >= 0,
      onset === null
        ? "no onset found"
        : `onset ${onset}, pre-roll ${result.preRollFrames}, error ${error} frames; placed at sample ${placedAt}`,
    );
  }
  const sha256 = await sha256Hex(result.bytes);
  add(
    "digest",
    sha256 === result.reportedSha256,
    sha256 === result.reportedSha256
      ? sha256
      : `bytes hash to ${sha256}, node reported ${result.reportedSha256}`,
  );
  return {
    state: checks.every((c) => c.ok) ? "pending_release" : "rejected",
    checks,
    gpuSeconds:
      result.gpuSeconds === null || !Number.isFinite(result.gpuSeconds)
        ? "unknown"
        : result.gpuSeconds,
    sha256,
  };
}

/**
 * Stored results by request identity. Replaying a request that already has
 * a stored, validated result returns it without starting another job.
 */
export class StoredEffects {
  private byKey = new Map<
    string,
    { assetRef: string; sha256: string; bytes: Uint8Array }
  >();
  generated = 0;
  async getOrRun(
    idempotencyKey: string,
    run: () => Promise<{ assetRef: string; sha256: string; bytes: Uint8Array }>,
  ) {
    const stored = this.byKey.get(idempotencyKey);
    if (stored) {
      if ((await sha256Hex(stored.bytes)) !== stored.sha256)
        throw new Error("Stored effect no longer matches its digest");
      return { from: "store" as const, ...stored };
    }
    this.generated += 1;
    const fresh = await run();
    this.byKey.set(idempotencyKey, fresh);
    return { from: "job" as const, ...fresh };
  }
}

/**
 * Whether a generated effect may appear among the project's choosable
 * assets. Only a result that passed every check and was then released by S05
 * with the same digest qualifies. A negative control (a rejected or
 * unreleased file, or one whose release names other bytes) never does.
 */
export function selectableEffect(item: {
  validation: { state: "pending_release" | "rejected"; sha256: string };
  release: { assetRef: string; sha256: string } | null;
}): boolean {
  return (
    item.validation.state === "pending_release" &&
    !!item.release &&
    !!item.release.assetRef &&
    item.release.sha256 === item.validation.sha256
  );
}

export interface EvidenceItem {
  item: string;
  owner: string;
  state: "missing" | "fixture_only";
}

/**
 * What #393 acceptance still needs, per effect type, kept separate: owned-node
 * evidence (a real run on an identified node) and the prerequisites for being
 * allowed to run at all.
 */
export function missingEvidence(kind: EffectKind): {
  kind: EffectKind;
  ownedNodeEvidence: EvidenceItem[];
  prerequisites: EvidenceItem[];
} {
  const measurement =
    kind === "ambience_loop"
      ? {
          item: "Loop boundary measured on a real output",
          owner: "S10 on an owned node",
          state: "missing" as const,
        }
      : {
          item: "Onset alignment to the intended tick on a real output",
          owner: "S10 on an owned node",
          state: "missing" as const,
        };
  return {
    kind,
    ownedNodeEvidence: [
      {
        item: "Run on an identified owned node (node ID, agent build)",
        owner: "S07 #388",
        state: "missing",
      },
      {
        item: "Model, build and seed recorded by the node",
        owner: "S07 #388",
        state: "missing",
      },
      {
        item: "Duration, sample rate and clipping measured on a real output",
        owner: "S10 on an owned node",
        state: "fixture_only",
      },
      measurement,
      {
        item: "GPU seconds from the node's own record",
        owner: "S06 #360 / S07 #388",
        state: "missing",
      },
      {
        item: "Output digest recorded at completion",
        owner: "S07 #388",
        state: "missing",
      },
      {
        item: "Replay from stored stems and retry without duplicate material or charge, on the real job API",
        owner: "S06 #381",
        state: "fixture_only",
      },
    ],
    prerequisites: [
      {
        item: "Approved in-house model with weights digest",
        owner: "S11 #394",
        state: "missing",
      },
      {
        item: "Approved data provenance record",
        owner: "S11 #375",
        state: "missing",
      },
      {
        item: "Owned capacity registered for sound work",
        owner: "S06 #376 / #381",
        state: "missing",
      },
      {
        item: "Versioned quote for owned GPU time",
        owner: "S12 #361",
        state: "missing",
      },
      {
        item: "Release path for a generated stem",
        owner: "S05 #363 / #374",
        state: "missing",
      },
      {
        item: "Spatial sound module merged (S1)",
        owner: "S10 #387",
        state: "fixture_only",
      },
    ],
  };
}
