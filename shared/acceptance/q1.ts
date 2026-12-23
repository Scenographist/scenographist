/**
 * Q1 · Accept a whole experience across independent outputs (#150).
 *
 * Session 12 owns this cross-session receipt. It does not build geometry,
 * scores, sound, manifests or receivers: those belong to their sessions. It
 * reads what they produce, as evidence records keyed by take and build, and
 * decides per target whether the evidence proves the frozen take arrived
 * intact. Parser, mock and fixture results are kept, but never count as a
 * receiver pass, and hardware targets without device evidence stay
 * "awaiting-device". Arithmetic is exact (shared/pricing/exact).
 */
import { type Exact, div, eq, exact, fromInteger, mul, parseDecimal, sub } from "../pricing/exact";

export const Q1_TARGETS = ["desktop", "cad-installer", "game", "film", "vr", "ar", "sound", "farm"] as const;
export type Q1Target = (typeof Q1_TARGETS)[number];

/** Targets whose acceptance needs a physical device or operator (#147). */
export const DEVICE_TARGETS: readonly Q1Target[] = ["vr", "ar", "farm"];
/** Targets read back from a published package, which must name its digest (#316). */
export const PACKAGE_TARGETS: readonly Q1Target[] = ["cad-installer", "game", "film"];

export interface TakeRef {
  label: "A" | "B";
  takeId: string;
  /** SHA-256 of the frozen take's canonical manifest (S05, #374). */
  digest: string;
}

/** The identities each target must carry through, by kind. */
export interface IdentitySet {
  objects?: string[];
  cameras?: string[];
  emitters?: string[];
  tracks?: string[];
  cues?: string[];
}

export interface Q1Expectation {
  release: string;
  /** Scene revision the evaluated takes were frozen from. */
  worldRevision: number;
  /** The take this evaluation accepts, and the other take it must not be mixed with. */
  take: TakeRef;
  otherTake?: TakeRef;
  identities: Partial<Record<Q1Target, IdentitySet>>;
  /** Film: zero-based, end-exclusive frame range of the take's transition. */
  filmFrames?: { start: number; end: number };
  /** Installer: the ordered visits of the route, repeats included. */
  routeOrder?: string[];
  /** ISO time the release was published; device evidence observed earlier cannot be about it. */
  releasedAt?: string;
}

export type EvidenceSourceKind = "receiver" | "parser" | "mock" | "fixture";

export interface EvidenceCheck {
  name: string;
  expected: string;
  observed: string | null;
  tolerance?: string;
  pass: boolean;
  /** How the observed value was obtained. A visual-only value keeps that label and cannot stand in for a measurement (#150). */
  fidelity?: "exact" | "measured" | "visual-only";
}

/**
 * A loss a receiver reported, tied to the package it was observed in. Package
 * targets require `packageDigest`: a note about another file says nothing
 * about this one.
 */
export interface KnownLoss {
  note: string;
  /** SHA-256 of the package the loss describes, with or without a `sha256:` prefix. */
  packageDigest?: string;
}

export interface EvidenceRecord {
  target: Q1Target;
  takeId: string;
  takeDigest: string;
  build: { release: string; worldRevision: number };
  /** Receiver identity. Package receivers also record the import/export options they ran with (#148). */
  source: { kind: EvidenceSourceKind; name: string; version: string; options?: string[] };
  /** Device the run used, and the #147 requirement it satisfies. */
  device?: {
    id: string;
    requirementRef: string;
    /** Only a physical device satisfies a #147 requirement; an emulator is development evidence. */
    kind: "physical" | "emulated";
    /** ISO time the device produced the evidence, from the run's own output. */
    observedAt: string;
    /** Backend the run reported using, e.g. a GPU API. Required for the farm target. */
    backend?: string;
  };
  /** #157 performance evidence for this same build. */
  performance?: { ref: string; release: string };
  /** Digest of the package the receiver read (#316 readback). */
  packageDigest?: string;
  /** AR only: placement calibration evidence. */
  calibration?: { ref: string; residualMetres: string };
  identities: IdentitySet;
  frameRange?: { start: number; end: number };
  routeOrder?: string[];
  checks: EvidenceCheck[];
  /** A bare string names no package, so package targets refuse it. */
  knownLosses?: (string | KnownLoss)[];
  evidenceLink?: string;
}

export type Q1Status = "pass" | "partial" | "fail" | "awaiting-device" | "pending";

export interface Q1Row {
  target: Q1Target;
  status: Q1Status;
  /** The first thing that went wrong, in evaluation order. */
  firstMismatch: string | null;
  notes: string[];
  nextAction: string | null;
}

export interface Q1Matrix {
  release: string;
  takeId: string;
  accepted: boolean;
  rows: Q1Row[];
  /** Target names or records the matrix could not place: any entry blocks acceptance. */
  rejected: string[];
}

/** A link identifies exact bytes only when it carries a full commit SHA or a SHA-256. */
export function isPinnedLink(link: string | undefined): boolean {
  return !!link && /(^|[^0-9a-f])([0-9a-f]{40}|[0-9a-f]{64})([^0-9a-f]|$)/i.test(link);
}

const NEXT: Record<Q1Target, string> = {
  desktop: "Run the desktop rehearsal on the frozen take and record its IDs.",
  "cad-installer": "Read the published package in the named CAD/installer receiver and record dimensions and route order.",
  game: "Import the package into the named game engine and record object and track mapping.",
  film: "Render the take's frame range offline and record frames and take ID.",
  vr: "Walk the frozen world on a #147 headset and record the world revision.",
  ar: "Calibrate placement on a #147 device and record the residual before review.",
  sound: "Play the take's emitters on a named monitor path and record onset and positions.",
  farm: "Render the take on an enrolled owned GPU and record the device and output digest.",
};

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const CPU_BACKENDS = ["cpu", "llvmpipe", "swiftshader", "software"];

/** Evaluates one target's records. Every rule names the issue it comes from. */
export function evaluateTarget(expect: Q1Expectation, target: Q1Target, records: EvidenceRecord[]): Q1Row {
  const mine = records.filter((r) => r.target === target);
  const notes: string[] = [];
  const row = (status: Q1Status, firstMismatch: string | null, nextAction: string | null = NEXT[target]): Q1Row => ({ target, status, firstMismatch, notes, nextAction });

  if (mine.length === 0) return row(DEVICE_TARGETS.includes(target) ? "awaiting-device" : "pending", "no evidence recorded");

  // Mixed A and B records for one target cannot accept either take.
  const takes = new Set(mine.map((r) => `${r.takeId}@${r.takeDigest}`));
  if (expect.otherTake && mine.some((r) => r.takeId === expect.otherTake!.takeId || r.takeDigest === expect.otherTake!.digest))
    return row("fail", `mixed takes: records for ${expect.otherTake.label} (${expect.otherTake.takeId}) found with ${expect.take.label}`);
  if (takes.size > 1) return row("fail", `records disagree on take or digest: ${Array.from(takes).sort().join(", ")}`);
  const wrongTake = mine.find((r) => r.takeId !== expect.take.takeId || r.takeDigest !== expect.take.digest);
  if (wrongTake) return row("fail", `take ${wrongTake.takeId}@${wrongTake.takeDigest} is not ${expect.take.label} ${expect.take.takeId}@${expect.take.digest}`);

  // A record from an earlier release or revision is evidence of something else.
  const superseded = mine.find((r) => r.build.release !== expect.release || r.build.worldRevision !== expect.worldRevision);
  if (superseded)
    return row("fail", `superseded: ${superseded.source.name} read release ${superseded.build.release} revision ${superseded.build.worldRevision}, expected ${expect.release} revision ${expect.worldRevision}`);

  const receivers = mine.filter((r) => r.source.kind === "receiver");
  for (const r of mine.filter((m) => m.source.kind !== "receiver")) notes.push(`${r.source.kind} result from ${r.source.name} ${r.source.version} is not a receiver pass`);

  // Identity and content checks apply to every record, receiver or not.
  for (const r of mine) {
    const missing = missingIdentities(expect.identities[target] ?? {}, r.identities);
    if (missing) return row("fail", `${r.source.name}: missing ${missing}`);
    const failed = r.checks.find((c) => !c.pass);
    if (failed) return row("fail", `${r.source.name}: ${failed.name} expected ${failed.expected}, observed ${failed.observed ?? "nothing"}`);
    if (target === "film" && expect.filmFrames && (!r.frameRange || r.frameRange.start !== expect.filmFrames.start || r.frameRange.end !== expect.filmFrames.end))
      return row("fail", `${r.source.name}: frame range ${r.frameRange ? `${r.frameRange.start}-${r.frameRange.end}` : "missing"}, expected ${expect.filmFrames.start}-${expect.filmFrames.end}`);
    if (target === "cad-installer" && expect.routeOrder && JSON.stringify(r.routeOrder ?? null) !== JSON.stringify(expect.routeOrder))
      return row("fail", `${r.source.name}: route order ${JSON.stringify(r.routeOrder ?? null)}, expected ${JSON.stringify(expect.routeOrder)}`);
  }

  if (receivers.length === 0) return row("pending", "only parser, mock or fixture evidence");

  for (const r of receivers) {
    if (!r.source.name || !r.source.version) return row("fail", "receiver name and version are required (#148)");
    if (PACKAGE_TARGETS.includes(target) && !r.packageDigest) return row("fail", `${r.source.name}: package digest missing (#316)`);
    if (PACKAGE_TARGETS.includes(target) && !r.source.options) return row("fail", `${r.source.name} ${r.source.version}: tested import/export options not recorded (#148)`);
    const badLoss = lossProblem(r, PACKAGE_TARGETS.includes(target));
    if (badLoss) return row("fail", `${r.source.name}: ${badLoss}`);
    if (DEVICE_TARGETS.includes(target) && !r.device) return row("awaiting-device", `${r.source.name}: no #147 device recorded`);
    if (DEVICE_TARGETS.includes(target) && r.device) {
      const d = r.device;
      if (d.kind !== "physical") return row("awaiting-device", `${r.source.name}: ${d.kind} device ${d.id} cannot satisfy ${d.requirementRef}`);
      const at = Date.parse(d.observedAt);
      if (!ISO_TIME.test(d.observedAt) || Number.isNaN(at)) return row("fail", `${r.source.name}: device evidence timestamp ${JSON.stringify(d.observedAt)} is not an ISO time`);
      if (expect.releasedAt && at < Date.parse(expect.releasedAt)) return row("fail", `${r.source.name}: device evidence observed ${d.observedAt}, before release ${expect.release} at ${expect.releasedAt}`);
      if (target === "farm" && (!d.backend || CPU_BACKENDS.includes(d.backend.toLowerCase())))
        return row("awaiting-device", `${r.source.name}: backend ${d.backend ?? "not recorded"} is not GPU evidence for the farm target`);
    }
    if (target === "ar" && !r.calibration) return row("awaiting-device", `${r.source.name}: AR placement has no calibration evidence`);
    if (DEVICE_TARGETS.includes(target) && (!r.performance || r.performance.release !== expect.release))
      return row("partial", `${r.source.name}: #157 performance evidence missing for release ${expect.release}`);
  }
  const visual = receivers.flatMap((r) => r.checks.filter((c) => c.fidelity === "visual-only").map((c) => `${r.source.name}: ${c.name}`));
  if (visual.length) {
    notes.push(...visual.map((v) => `visual-only: ${v}`));
    return row("partial", `${visual[0]} is visual-only, not a measurement`, "Measure the value in the receiver, or accept it as visual-only.");
  }
  const unpinned = receivers.find((r) => !isPinnedLink(r.evidenceLink));
  if (unpinned) return row("partial", `${unpinned.source.name}: evidence link ${unpinned.evidenceLink ?? "missing"} does not pin a commit SHA or SHA-256`, "Record the evidence at an immutable commit or digest.");
  const losses = receivers.flatMap((r) => r.knownLosses ?? []);
  if (losses.length) {
    notes.push(...losses.map((l) => `known loss: ${lossNote(l)}`));
    return row("partial", null, "Decide whether the recorded losses are acceptable for release.");
  }
  return row("pass", null, null);
}

const lossNote = (l: string | KnownLoss) => (typeof l === "string" ? l : l.note);
const bareDigest = (d: string) => d.toLowerCase().replace(/^sha256:/, "");

/** Why a record's loss notes cannot be read as losses of the package it names, or null. */
function lossProblem(r: EvidenceRecord, needsDigest: boolean): string | null {
  for (const l of r.knownLosses ?? []) {
    const note = JSON.stringify(lossNote(l));
    const digest = typeof l === "string" ? undefined : l.packageDigest;
    if (!digest) {
      if (needsDigest) return `loss note ${note} does not name the package it describes`;
    } else if (!r.packageDigest || bareDigest(digest) !== bareDigest(r.packageDigest))
      return `loss note ${note} describes package ${digest}, not ${r.packageDigest ?? "a recorded package"}`;
  }
  return null;
}

function missingIdentities(expected: IdentitySet, observed: IdentitySet): string | null {
  for (const kind of ["objects", "cameras", "emitters", "tracks", "cues"] as const) {
    const have = new Set(observed[kind] ?? []);
    const gone = (expected[kind] ?? []).filter((id) => !have.has(id));
    if (gone.length) return `${kind} ${gone.join(", ")}`;
  }
  return null;
}

/** The whole matrix. Acceptance needs every target to pass. */
export function evaluate(expect: Q1Expectation, records: EvidenceRecord[], targets: readonly Q1Target[] = Q1_TARGETS): Q1Matrix {
  const known = (t: string): t is Q1Target => (Q1_TARGETS as readonly string[]).includes(t);
  const rejected: string[] = [];
  const seen = new Set<string>();
  const placed: Q1Target[] = [];
  for (const t of targets) {
    if (!known(t)) rejected.push(`unknown target ${t}`);
    else if (seen.has(t)) rejected.push(`duplicate target ${t}`);
    else placed.push(t);
    seen.add(t);
  }
  for (const r of records) if (!known(r.target)) rejected.push(`record for unknown target ${String(r.target)} from ${r.source?.name ?? "unnamed source"}`);
  const rows = placed.map((t) => evaluateTarget(expect, t, records));
  // Acceptance is over all of Q1, never over the subset a caller asked about.
  const accepted = rejected.length === 0 && Q1_TARGETS.every((t) => rows.some((r) => r.target === t && r.status === "pass"));
  return { release: expect.release, takeId: expect.take.takeId, accepted, rows, rejected };
}

export function matrixMarkdown(m: Q1Matrix): string {
  const lines = [
    // The matrix is component evidence; the owner's release decision is recorded elsewhere.
    `Release ${m.release} · take ${m.takeId} · ${m.accepted ? "every target passes; owner decision pending" : "not accepted"}`,
    ...m.rejected.map((r) => `Rejected: ${r}`),
    "",
    "| Target | Status | First mismatch | Next action |",
    "| --- | --- | --- | --- |",
    ...m.rows.map((r) => `| ${r.target} | ${r.status} | ${r.firstMismatch ?? "—"} | ${r.nextAction ?? "—"} |`),
  ];
  return lines.join("\n");
}

// ---- The A/B arithmetic Q1 states, exactly ---------------------------------

/** Native framed opening: outer w × h × d less a centred aperture through the depth. */
export function framedOpeningVolume(outer: { w: string; h: string; d: string }, aperture: { w: string; h: string }): Exact {
  const d = parseDecimal(outer.d);
  return sub(mul(mul(parseDecimal(outer.w), parseDecimal(outer.h)), d), mul(mul(parseDecimal(aperture.w), parseDecimal(aperture.h)), d));
}

/** Zero-based frame index at time t (seconds) for a rational frame rate. */
export function frameAt(seconds: string, fps: { n: number; d?: number }): Exact {
  return mul(parseDecimal(seconds), exact(BigInt(fps.n), BigInt(fps.d ?? 1)));
}

export function sampleAt(seconds: string, rate: number): Exact {
  return mul(parseDecimal(seconds), fromInteger(rate));
}

export function durationSeconds(frames: number, fps: { n: number; d?: number }): Exact {
  return div(fromInteger(frames), exact(BigInt(fps.n), BigInt(fps.d ?? 1)));
}


// ---- Take A → B: what changed, by stable ID ---------------------------------

export interface TakeSnapshot {
  takeId: string;
  objects: { id: string; transform: number[]; features?: Record<string, string> }[];
  emitters: { id: string; transform: number[] }[];
  cues: { id: string; trackId: string; at: string }[];
}

export interface TakeDiff {
  changedObjects: string[];
  changedFeatures: string[];
  movedEmitters: string[];
  retimedCues: string[];
  addedIds: string[];
  removedIds: string[];
  retrackedCues: string[];
}

/** Compares two frozen snapshots by stable ID. Nothing is matched by name or position. */
export function diffTakes(a: TakeSnapshot, b: TakeSnapshot): TakeDiff {
  const out: TakeDiff = { changedObjects: [], changedFeatures: [], movedEmitters: [], retimedCues: [], addedIds: [], removedIds: [], retrackedCues: [] };
  const by = <T extends { id: string }>(xs: T[]) => new Map(xs.map((x) => [x.id, x] as const));
  const pairs = <T extends { id: string }>(xa: T[], xb: T[], kind: string, onBoth: (p: T, q: T) => void) => {
    const ma = by(xa), mb = by(xb);
    ma.forEach((p, id) => {
      const q = mb.get(id);
      if (q) onBoth(p, q);
      else out.removedIds.push(`${kind}:${id}`);
    });
    mb.forEach((_q, id) => {
      if (!ma.has(id)) out.addedIds.push(`${kind}:${id}`);
    });
  };
  pairs(a.objects, b.objects, "object", (p, q) => {
    if (JSON.stringify(p.transform) !== JSON.stringify(q.transform)) out.changedObjects.push(p.id);
    const keys = new Set([...Object.keys(p.features ?? {}), ...Object.keys(q.features ?? {})]);
    keys.forEach((k) => {
      if ((p.features ?? {})[k] !== (q.features ?? {})[k]) out.changedFeatures.push(`${p.id}#${k}`);
    });
  });
  pairs(a.emitters, b.emitters, "emitter", (p, q) => {
    if (JSON.stringify(p.transform) !== JSON.stringify(q.transform)) out.movedEmitters.push(p.id);
  });
  pairs(a.cues, b.cues, "cue", (p, q) => {
    if (!eq(parseDecimal(p.at), parseDecimal(q.at))) out.retimedCues.push(p.id);
    if (p.trackId !== q.trackId) out.retrackedCues.push(p.id);
  });
  for (const list of Object.values(out)) list.sort();
  return out;
}

/** Canonical JSON (sorted keys) for digests of frozen snapshots. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

