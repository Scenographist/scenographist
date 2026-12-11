/**
 * Reconstruction evidence (#31): inputs pinned to a frozen take, a request
 * shaped for the node agent, metrics against authored labels, and a run
 * record that keeps local fit evidence apart from the physical benchmark.
 *
 * A1 (#374, frozen take inputs) and A2 (#363, upload verification) have no
 * published interface yet; `TakeInputsPort` is the local stub of what this
 * fit needs from them (integration.ts adapts S05's take publication v1 to it).
 * F3's assignment landed with #398 (native/agent/protocol.ts); its F1/F2 wire
 * fields there are still S06's local mock, so this maps onto that type and
 * is used only through a local executor.
 */
import type { Assignment } from "../../native/agent/protocol";
import { FIT_ALGORITHM, type Camera, type FittedBox, type TargetBox } from "./fit";

// ----------------------------------------------------------------- A1/A2 stub

export interface TakeAsset {
  name: string;
  sha256: string;
  bytes: number;
  /** A2: only verified files may be used. */
  verification: "verified" | "quarantined" | "rejected";
}
export interface TakeInputsPort {
  takeId: string;
  contentDigest: string;
  source: "stub";
  asset(name: string): TakeAsset | undefined;
}
export function stubTake(takeId: string, contentDigest: string, assets: TakeAsset[]): TakeInputsPort {
  const byName = new Map(assets.map((a) => [a.name, a]));
  return { takeId, contentDigest, source: "stub", asset: (n) => byName.get(n) };
}

export async function sha256Hex(bytes: Uint8Array) {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Admit an input only if the take pins it, A2 verified it, and its bytes hash to the pinned digest. */
export async function admitInput(take: TakeInputsPort, name: string, bytes: Uint8Array) {
  const pinned = take.asset(name);
  if (!pinned) return { ok: false as const, reason: `${name} is not in take ${take.takeId}` };
  if (pinned.verification !== "verified") return { ok: false as const, reason: `${name} is ${pinned.verification}` };
  const digest = await sha256Hex(bytes);
  if (digest !== pinned.sha256 || bytes.length !== pinned.bytes) return { ok: false as const, reason: `${name} digest differs from the take` };
  return { ok: true as const, digest };
}

// ------------------------------------------------------------------ F3 mapping

export const RECONSTRUCTION_RECIPE = { id: "native-calibrated-box-fit", version: "1" } as const;
/** #398's Assignment, as merged. */
export type AgentAssignmentShape = Assignment;
export function toAgentAssignment(req: {
  jobId: string;
  attemptId: string;
  leaseExpiresAt: string;
  take: TakeInputsPort;
  inputNames: string[];
  urlFor: (name: string) => string;
  camera: Camera;
  /** Extra recipe parameters, such as the mask layout of a packed input. */
  params?: Record<string, unknown>;
}): AgentAssignmentShape {
  const inputs = req.inputNames.map((name) => {
    const a = req.take.asset(name);
    if (!a || a.verification !== "verified") throw new Error(`${name} is not a verified input of take ${req.take.takeId}`);
    return { name, url: req.urlFor(name), bytes: a.bytes, sha256: a.sha256 };
  });
  return {
    jobId: req.jobId,
    attemptId: req.attemptId,
    leaseExpiresAt: req.leaseExpiresAt,
    recipe: { ...RECONSTRUCTION_RECIPE },
    inputs,
    outputs: [{ name: "fit.json", maxBytes: 1_000_000, mediaType: "application/json" }],
    limits: { wallClockMs: 120_000, scratchBytes: 256 * 1024 * 1024, inputBytes: inputs.reduce((s, i) => s + i.bytes, 0) },
    params: { ...req.params, takeId: req.take.takeId, takeDigest: req.take.contentDigest, algorithm: FIT_ALGORITHM, camera: req.camera },
  };
}

// --------------------------------------------------------------------- metrics

export interface Match {
  targetId: string;
  sourceId: string;
  translationError: number;
  angularErrorDeg: number;
  /** Fitted minus authored, metres; null for a dimension the fit did not measure. */
  residuals: { width: number | null; depth: number | null; height: number | null };
}
/** Greedy one-to-one matching by label, then by nearest centre within `radius` metres. */
export function matchObjects(fit: FittedBox[], targets: TargetBox[], radius = 1) {
  const pairs: { f: FittedBox; t: TargetBox; d: number }[] = [];
  for (const f of fit)
    for (const t of targets)
      if (f.label === t.label) {
        const d = Math.hypot(f.centre.x - t.centre.x, f.centre.z - t.centre.z);
        if (d <= radius) pairs.push({ f, t, d });
      }
  pairs.sort((a, b) => a.d - b.d || a.t.id.localeCompare(b.t.id));
  const usedF = new Set<string>(), usedT = new Set<string>(), matches: Match[] = [];
  for (const { f, t } of pairs) {
    if (usedF.has(f.sourceId) || usedT.has(t.id)) continue;
    usedF.add(f.sourceId);
    usedT.add(t.id);
    const yaw = Math.abs(((f.yawDeg - t.yawDeg + 540) % 360) - 180);
    matches.push({
      targetId: t.id,
      sourceId: f.sourceId,
      translationError: Math.hypot(f.centre.x - t.centre.x, f.centre.y - t.size.height / 2, f.centre.z - t.centre.z),
      angularErrorDeg: yaw,
      residuals: {
        width: f.width.measured ? f.width.value - t.size.width : null,
        depth: f.depth.measured ? f.depth.value - t.size.depth : null,
        height: f.height.measured ? f.height.value - t.size.height : null,
      },
    });
  }
  return {
    matches,
    /** Authored objects with no fitted object: reported, never filled in. */
    missing: targets.filter((t) => !usedT.has(t.id)).map((t) => t.id),
    /** Fitted objects with no authored label. */
    unmatched: fit.filter((f) => !usedF.has(f.sourceId)).map((f) => f.sourceId),
    precision: fit.length ? matches.length / fit.length : null,
    recall: targets.length ? matches.length / targets.length : null,
  };
}

/** Pose residuals (translation and angle), kept apart from dimension residuals. */
export function poseResiduals(matches: Match[]) {
  const mean = (xs: number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
  return {
    translationMetres: { mean: mean(matches.map((m) => m.translationError)), max: matches.length ? Math.max(...matches.map((m) => m.translationError)) : null, n: matches.length },
    angleDegrees: { mean: mean(matches.map((m) => m.angularErrorDeg)), max: matches.length ? Math.max(...matches.map((m) => m.angularErrorDeg)) : null, n: matches.length },
  };
}

/** Mean absolute residual per axis over measured dimensions only, with how many were measured. */
export function meanAbsResiduals(matches: Match[]) {
  const m = (k: keyof Match["residuals"]) => {
    const xs = matches.map((x) => x.residuals[k]).filter((v): v is number => v !== null);
    return { mean: xs.length ? xs.reduce((s, v) => s + Math.abs(v), 0) / xs.length : null, measured: xs.length };
  };
  return { width: m("width"), depth: m("depth"), height: m("height") };
}

// ------------------------------------------------------------------ run record

export interface RunRecord {
  schema: "scenographist.reconstruction-run/v1";
  evidence: "local-synthetic-fit";
  codeRevision: string;
  algorithm: string;
  dataDigest: string;
  takeId: string;
  metrics: ReturnType<typeof matchObjects> & { meanAbsResiduals: ReturnType<typeof meanAbsResiduals>; poseResiduals: ReturnType<typeof poseResiduals> };
  /** Never estimated: unset until measured on owned hardware. */
  gpuMemoryBytes: null;
  runtimeMs: null;
  hardware: { status: "not-measured"; reason: string };
  physicalBenchmark: { status: "outstanding"; requires: string[] };
}
export function runRecord(r: { codeRevision: string; dataDigest: string; takeId: string; fit: FittedBox[]; targets: TargetBox[] }): RunRecord {
  if (!/^[0-9a-f]{7,40}$/.test(r.codeRevision)) throw new Error("codeRevision must be a git commit");
  if (!/^[0-9a-f]{64}$/.test(r.dataDigest)) throw new Error("dataDigest must be SHA-256");
  const metrics = matchObjects(r.fit, r.targets);
  return {
    schema: "scenographist.reconstruction-run/v1",
    evidence: "local-synthetic-fit",
    codeRevision: r.codeRevision,
    algorithm: FIT_ALGORITHM,
    dataDigest: r.dataDigest,
    takeId: r.takeId,
    metrics: { ...metrics, meanAbsResiduals: meanAbsResiduals(metrics.matches), poseResiduals: poseResiduals(metrics.matches) },
    gpuMemoryBytes: null,
    runtimeMs: null,
    hardware: { status: "not-measured", reason: "no owned GPU machine is attached to this session" },
    physicalBenchmark: {
      status: "outstanding",
      requires: [
        "an owner-approved, permitted photo of a measured physical set",
        "tape-measured labels for every object",
        "a run on owned hardware (F3 agent) recording GPU memory and runtime",
        "A1 frozen take and A2 verification of the photo",
        "for a learned (GPU) reconstruction: owner approval of the cloud GPU rental in #150, a named GPU model and memory, pinned weights with licence and digest, and the same held-out photo set scored by this record",
        "a CPU run of this native fit on the same photos as the baseline the GPU run must beat",
      ],
    },
  };
}
