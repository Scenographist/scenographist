/**
 * Infrastructure cost record for first-party cloud compute (#361 scope of
 * 12 December 2026, #415 pilot). Pure functions over synthetic or recorded
 * lines: no provider calls, no ledger, no customer prices.
 *
 * The infrastructure bill is kept apart from anything quoted to a user. The
 * 25% hosted-model margin in rate-catalog.ts does not apply here: nothing in
 * this module produces a retail tariff. Reservations and balances stay with
 * S06 (#360); this module only attributes what compute cost.
 */
import { deviceNameKind } from "../device-class";
import { add, cmp, div, fromInteger, isNegative, mul, parseDecimal, sub, sum, toExactString, type Exact } from "./exact";

export const COST_COMPONENTS = ["boot", "warm-compute", "idle", "retry", "failed-attempt", "storage", "transfer", "teardown"] as const;
export type CostComponent = (typeof COST_COMPONENTS)[number];

/** Where an amount came from. Only a dated bill settles what infrastructure actually cost. */
export type RateProvenanceKind = "fixture" | "dated-offer" | "dated-bill";

export interface RateProvenance {
  kind: RateProvenanceKind;
  /** Version or document identity, e.g. a dated offer label or bill period. */
  ref: string;
  /** ISO date the price or bill applies to. */
  datedOn: string;
}

export interface CostLine {
  environment: string;
  workload: string;
  node: string;
  attempt: number;
  component: CostComponent;
  currency: "USD";
  /** Decimal USD. null means the amount is unknown and must stay visible as such. */
  amountUsd: string | null;
  window: { from: string; to: string };
  rate: RateProvenance;
}

export interface AttemptOutcome {
  attempt: number;
  /** Accepted deliverables this attempt released (e.g. stills passing review). */
  accepted: number;
  status: "accepted" | "rejected" | "failed" | "interrupted";
}

export interface CostSummary {
  currency: "USD";
  /** Sum of the known amounts only. */
  knownTotalUsd: string;
  unknownLines: number;
  byComponent: Record<CostComponent, string>;
  /** Attempts that delivered nothing still carry their cost here. */
  unsuccessfulAttemptsUsd: string;
  acceptedDeliverables: number;
  /**
   * Known total divided by accepted deliverables. `undefined-zero-accepted`
   * when nothing was accepted; `incomplete` while any amount is unknown.
   */
  unitCost: { status: "defined"; usd: string } | { status: "undefined-zero-accepted" } | { status: "incomplete"; unknownLines: number };
  /** `pending-bill` until every line is reconciled against a dated bill. */
  billStatus: "reconciled" | "pending-bill";
  problems: string[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

export function validateLine(l: CostLine): string[] {
  const where = `${l.environment}/${l.workload}/${l.node}#${l.attempt} ${l.component}`;
  const out: string[] = [];
  if (!(COST_COMPONENTS as readonly string[]).includes(l.component)) out.push(`${where}: unknown component`);
  if (l.currency !== "USD") out.push(`${where}: unsupported currency ${String(l.currency)}`);
  if (!Number.isInteger(l.attempt) || l.attempt < 1) out.push(`${where}: attempt must be a positive integer`);
  if (!ISO_DATE.test(l.window.from) || !ISO_DATE.test(l.window.to) || l.window.to < l.window.from) out.push(`${where}: invalid time window`);
  if (!l.rate.ref || !ISO_DATE.test(l.rate.datedOn)) out.push(`${where}: rate provenance needs a reference and a date`);
  if (l.amountUsd !== null) {
    let v: Exact | null = null;
    try { v = parseDecimal(l.amountUsd); } catch { out.push(`${where}: amount ${l.amountUsd} is not a decimal`); }
    if (v && isNegative(v)) out.push(`${where}: negative amount`);
  }
  return out;
}

/** Attributes every line, including failed and interrupted attempts, and divides by accepted deliverables only. */
export function summarizeCost(lines: readonly CostLine[], attempts: readonly AttemptOutcome[]): CostSummary {
  const problems = lines.flatMap(validateLine);
  const seenAttempts = new Set<number>();
  for (const a of attempts) {
    if (seenAttempts.has(a.attempt)) problems.push(`attempt ${a.attempt} reported twice`);
    seenAttempts.add(a.attempt);
    if (!Number.isInteger(a.accepted) || a.accepted < 0) problems.push(`attempt ${a.attempt}: accepted must be a non-negative integer`);
    if (a.status !== "accepted" && a.accepted > 0) problems.push(`attempt ${a.attempt}: ${a.status} attempt cannot release accepted deliverables`);
  }
  for (const l of lines) if (!seenAttempts.has(l.attempt)) problems.push(`cost for attempt ${l.attempt} has no recorded outcome`);

  const valid = lines.filter((l) => validateLine(l).length === 0);
  const known = valid.filter((l) => l.amountUsd !== null);
  const amount = (l: CostLine) => parseDecimal(l.amountUsd as string);
  const byComponent = {} as Record<CostComponent, string>;
  for (const c of COST_COMPONENTS) byComponent[c] = toExactString(sum(known.filter((l) => l.component === c).map(amount)));
  const knownTotal = sum(known.map(amount));
  const unsuccessful = new Set(attempts.filter((a) => a.status !== "accepted").map((a) => a.attempt));
  const unsuccessfulTotal = sum(known.filter((l) => unsuccessful.has(l.attempt)).map(amount));
  const unknownLines = lines.length - known.length;
  const acceptedDeliverables = attempts.filter((a) => a.status === "accepted").reduce((n, a) => n + Math.max(0, a.accepted), 0);

  let unitCost: CostSummary["unitCost"];
  if (unknownLines > 0) unitCost = { status: "incomplete", unknownLines };
  else if (acceptedDeliverables === 0) unitCost = { status: "undefined-zero-accepted" };
  else unitCost = { status: "defined", usd: toExactString(div(knownTotal, fromInteger(acceptedDeliverables))) };

  const billStatus = lines.length > 0 && lines.every((l) => l.rate.kind === "dated-bill" && l.amountUsd !== null) ? "reconciled" : "pending-bill";
  return {
    currency: "USD",
    knownTotalUsd: toExactString(knownTotal),
    unknownLines,
    byComponent,
    unsuccessfulAttemptsUsd: toExactString(unsuccessfulTotal),
    acceptedDeliverables,
    unitCost,
    billStatus,
    problems,
  };
}

// ---- Pilot approval ---------------------------------------------------------

/** A dated cloud offer the owner is asked to approve. Synthetic in tests; real terms stay private. */
export interface PilotOffer {
  offerRef: string;
  region: string;
  hardware: { accelerator: string; driver: string };
  datedOn: string;
  /** Hourly compute price; null when the offer does not publish one. */
  computePerHourUsd: string | null;
  /** Storage for the pilot's whole retention, as a bounded amount. */
  storageBoundUsd: string | null;
  transferBoundUsd: string | null;
  maxHours: number;
  shutdownBy: string;
  imageDigest: string;
  inputDigests: string[];
}

export interface PilotApproval {
  /** canonical digest of the offer the owner approved */
  offerFingerprint: string;
  capUsd: string;
  /** Who approved and when: absent until the owner records it. Never filled in by tooling. */
  approvedBy: string | null;
}

export type PilotGateStep =
  | "estimate-compute"
  | "estimate-storage"
  | "estimate-transfer"
  | "owner-approval"
  | "cap-covers-estimate"
  | "offer-unchanged";

export interface PilotGate {
  /** Upper bound of compute, storage and transfer for the offer, when every part is known. */
  estimateUsd: string | null;
  admitted: boolean;
  /** The first unmet step, in a fixed order, so an operator always knows what to do next. */
  nextUnmet: PilotGateStep | null;
  unmet: PilotGateStep[];
}

/** Material terms: anything here changing makes a prior approval and cap inapplicable. */
export function offerFingerprint(o: PilotOffer): string {
  const material = {
    offerRef: o.offerRef, region: o.region, hardware: o.hardware, datedOn: o.datedOn,
    computePerHourUsd: o.computePerHourUsd, storageBoundUsd: o.storageBoundUsd, transferBoundUsd: o.transferBoundUsd,
    maxHours: o.maxHours, shutdownBy: o.shutdownBy, imageDigest: o.imageDigest, inputDigests: o.inputDigests.slice().sort(),
  };
  return JSON.stringify(material);
}

export function pilotEstimate(o: PilotOffer): Exact | null {
  if (o.computePerHourUsd === null || o.storageBoundUsd === null || o.transferBoundUsd === null) return null;
  return add(add(mul(parseDecimal(o.computePerHourUsd), fromInteger(o.maxHours)), parseDecimal(o.storageBoundUsd)), parseDecimal(o.transferBoundUsd));
}

export function pilotGate(o: PilotOffer, approval: PilotApproval | null): PilotGate {
  const unmet: PilotGateStep[] = [];
  if (o.computePerHourUsd === null) unmet.push("estimate-compute");
  if (o.storageBoundUsd === null) unmet.push("estimate-storage");
  if (o.transferBoundUsd === null) unmet.push("estimate-transfer");
  const estimate = pilotEstimate(o);
  if (!approval || !approval.approvedBy) unmet.push("owner-approval");
  if (approval && approval.offerFingerprint !== offerFingerprint(o)) unmet.push("offer-unchanged");
  if (!estimate || !approval || cmp(parseDecimal(approval.capUsd), estimate) < 0) unmet.push("cap-covers-estimate");
  const order: PilotGateStep[] = ["estimate-compute", "estimate-storage", "estimate-transfer", "owner-approval", "offer-unchanged", "cap-covers-estimate"];
  const sorted = order.filter((s) => unmet.includes(s));
  return { estimateUsd: estimate ? toExactString(estimate) : null, admitted: sorted.length === 0, nextUnmet: sorted[0] ?? null, unmet: sorted };
}

/** Running guard: stop admitting work when the remaining cap cannot cover the next attempt's bound. */
export function admitNextAttempt(capUsd: string, spentKnownUsd: string, unknownLines: number, nextAttemptBoundUsd: string): { admit: boolean; reason: string } {
  if (unknownLines > 0) return { admit: false, reason: `${unknownLines} cost line(s) unknown; remaining budget cannot be shown` };
  const left = sub(parseDecimal(capUsd), parseDecimal(spentKnownUsd));
  if (cmp(left, parseDecimal(nextAttemptBoundUsd)) < 0) return { admit: false, reason: `remaining ${toExactString(left)} USD is below the next attempt bound ${nextAttemptBoundUsd} USD` };
  return { admit: true, reason: "within cap" };
}

// ---- Accelerated evidence -----------------------------------------------------

export interface BackendEvidence {
  /** Backend the recipe asked for. */
  requested: "cpu" | "gpu";
  /** Backend the renderer reported it actually used, from the run's own output. */
  actual: string | null;
  deviceName: string | null;
}

/** A GPU VM running a CPU recipe, or a renderer that fell back, is CPU evidence. */
export function acceleratedEvidence(e: BackendEvidence): { counts: boolean; reason: string } {
  if (!e.actual) return { counts: false, reason: "actual backend not recorded by the run" };
  if (deviceNameKind(e.actual) === "software") return { counts: false, reason: `actual backend ${e.actual} is CPU evidence` };
  if (e.requested !== "gpu") return { counts: false, reason: "recipe requested CPU" };
  if (!e.deviceName) return { counts: false, reason: "accelerator device not recorded" };
  // A GPU API such as Vulkan can run on the CPU: the device name decides, not the API.
  if (deviceNameKind(e.deviceName) !== "not-software") return { counts: false, reason: `device ${e.deviceName} is not a known hardware GPU` };
  return { counts: true, reason: `${e.actual} on ${e.deviceName}` };
}

// ---- Shareable evidence -------------------------------------------------------

const PRIVATE_KEY = /(account|tenant|subscription|project[-_]?id|credential|secret|token|password|api[-_]?key|access[-_]?key|private[-_]?key|bearer|ssh)/i;

/** Lists keys in a would-be shared artifact that look like account or credential fields. */
export function privateFields(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => privateFields(v, `${path}[${i}]`));
  if (value && typeof value === "object")
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => [...(PRIVATE_KEY.test(k) ? [`${path}.${k}`] : []), ...privateFields(v, `${path}.${k}`)]);
  return [];
}

/** Aggregate evidence fit for sharing: totals only, no nodes, windows or rate references. */
export function shareableSummary(s: CostSummary): Pick<CostSummary, "currency" | "knownTotalUsd" | "unknownLines" | "byComponent" | "unsuccessfulAttemptsUsd" | "acceptedDeliverables" | "unitCost" | "billStatus"> {
  return { currency: s.currency, knownTotalUsd: s.knownTotalUsd, unknownLines: s.unknownLines, byComponent: s.byComponent,
    unsuccessfulAttemptsUsd: s.unsuccessfulAttemptsUsd, acceptedDeliverables: s.acceptedDeliverables, unitCost: s.unitCost, billStatus: s.billStatus };
}
