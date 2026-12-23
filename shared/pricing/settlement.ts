/**
 * Settlement contract for catalog-priced Cloudflare model usage (#361).
 *
 * Pure functions and an in-memory book, for S06's ledger (#360) to adopt or
 * adapt: this module never touches balances, D1 or Stripe. It uses the names
 * #360 publishes (a versioned quote or cap, one stable accounting-event ID and
 * a logical job ID, settle or release, immutable receipts) and adds the rate
 * fields that P1 owns. A settlement is priced at the authorized rate version,
 * never at a later published price, and the customer charge never exceeds
 * the authorized cap; anything above it is absorbed by the operator.
 */
import { type Exact, ZERO, add, cmp, fromInteger, isZero, mul, parseExact, sub, sum, toExactString } from "./exact";
import { type Catalog, lookupRate } from "./rate-catalog";
import type { Quote } from "./quote";

export interface Authorization {
  accountingEventId: string;
  logicalJobId: string;
  rateVersion: string;
  /** Models the quote priced; a settlement for any other model is refused. */
  models: string[];
  quotedRetailUsd: string;
  /** Most the customer can be charged for this job, retries included. */
  capRetailUsd: string;
  estimate: boolean;
  /**
   * "model unit" pairs the quote priced. Usage in any other unit is a changed
   * scope that needs a fresh quote. Absent on authorizations made before it existed.
   */
  scope?: string[];
}

export type AuthorizeResult = { ok: true; authorization: Authorization } | { ok: false; reason: "quote-unavailable" | "cap-below-quote" | "cap-required-for-estimate" };

/**
 * Preauthorization carries the quote's rate version. A metered quote's cap is
 * its total; an estimated quote needs an explicit cap at or above the estimate.
 */
export function authorize(q: Quote, ids: { accountingEventId: string; logicalJobId: string }, capRetailUsd?: string): AuthorizeResult {
  const pub = q.public;
  if (pub.status !== "priced") return { ok: false, reason: "quote-unavailable" };
  const quoted = parseExact(pub.totalRetailUsd);
  if (pub.estimate && capRetailUsd === undefined) return { ok: false, reason: "cap-required-for-estimate" };
  const cap = capRetailUsd === undefined ? quoted : parseExact(capRetailUsd);
  if (cmp(cap, quoted) < 0) return { ok: false, reason: "cap-below-quote" };
  return {
    ok: true,
    authorization: Object.freeze({
      ...ids,
      rateVersion: pub.rateVersion,
      models: Array.from(new Set(pub.lines.map((l) => l.model))).sort(),
      quotedRetailUsd: pub.totalRetailUsd,
      capRetailUsd: toExactString(cap),
      estimate: pub.estimate,
      scope: Array.from(new Set(pub.lines.map((l) => `${l.model} ${l.unit}`))).sort(),
    }),
  };
}

/**
 * How the provider attested a quantity. Only "metered" can be charged: an
 * "estimated" quantity at settlement is not observed consumption, so its line
 * stays unresolved like a missing meter.
 */
export type UsageSource = "metered" | "estimated" | "missing";

export interface AttemptUsage {
  unit: string;
  /** Whole units as reported; missing when the meter did not report. */
  quantity?: number;
  source: UsageSource;
}

export interface Attempt {
  attemptId: string;
  model: string;
  /** "completed" means a usable result was accepted for the job. */
  outcome: "completed" | "failed" | "cancelled";
  usage: AttemptUsage[];
}

export interface ReceiptLine {
  attemptId: string;
  model: string;
  unit: string;
  usageSource: UsageSource;
  /** null when the meter is missing: the line is unresolved, never zero. */
  billedQuantity: number | null;
  retailUsd: string | null;
  /** Who pays: the customer for the accepted attempt, the operator for failed retries. */
  payer: "customer" | "operator" | "none";
}

export interface Receipt {
  accountingEventId: string;
  logicalJobId: string;
  rateVersion: string;
  /** Present on new receipts so an unresolved receipt can retain its quote on replay. */
  quoteBasis?: Pick<Authorization, "models" | "scope" | "quotedRetailUsd" | "estimate">;
  status: "settled" | "released" | "unresolved";
  lines: ReceiptLine[];
  capRetailUsd: string;
  chargedRetailUsd: string;
  releasedRetailUsd: string;
  /** Retail value of usage the operator absorbed: failed attempts and anything above the cap. */
  absorbedRetailUsd: string;
  /** Cloudflare neuron counts seen alongside token units: telemetry for the same consumption, never billed. */
  neuronTelemetry: number;
}

export type SettleResult = { ok: true; receipt: Receipt } | { ok: false; reason: "model-substituted" | "scope-changed" | "invalid-usage" | "rate-unavailable"; detail: string };

export function settle(catalog: Catalog, auth: Authorization, attempts: Attempt[]): SettleResult {
  const lines: ReceiptLine[] = [];
  const customer: Exact[] = [], operator: Exact[] = [];
  // An empty report does not attest to cancellation or zero metered usage.
  let unresolved = attempts.length === 0 && auth.models.length > 0;
  let neuronTelemetry = 0;
  const accepted = attempts.filter((a) => a.outcome === "completed");
  if (accepted.length > 1) return { ok: false, reason: "invalid-usage", detail: "More than one accepted result for one logical job" };
  const attemptIds = new Set<string>();
  const scope = auth.scope ? new Set(auth.scope) : null;

  for (const attempt of attempts) {
    if (!attempt.attemptId || attemptIds.has(attempt.attemptId)) {
      return { ok: false, reason: "invalid-usage", detail: "Missing or duplicate attempt ID" };
    }
    attemptIds.add(attempt.attemptId);
    if (!auth.models.includes(attempt.model))
      return { ok: false, reason: "model-substituted", detail: `${attempt.model} was not in the authorized quote` };
    const pricedUnits = new Set(
      catalogUnits(catalog, auth.rateVersion, attempt.model),
    );
    const seenUnits = new Set<string>();
    const lineStart = lines.length;
    for (const u of attempt.usage) {
      if (seenUnits.has(u.unit)) {
        return { ok: false, reason: "invalid-usage", detail: `${attempt.attemptId} repeats the ${u.unit} meter` };
      }
      seenUnits.add(u.unit);
      // Neurons and token counts describe the same consumption: bill one.
      if (u.unit === "neuron" && pricedUnits.size > 0 && !pricedUnits.has("neuron")) {
        if (u.source === "metered" && u.quantity !== undefined) {
          if (!Number.isSafeInteger(u.quantity) || u.quantity < 0 || !Number.isSafeInteger(neuronTelemetry + u.quantity)) {
            return { ok: false, reason: "invalid-usage", detail: `${attempt.attemptId} has invalid neuron telemetry` };
          }
          neuronTelemetry += u.quantity;
        }
        continue;
      }
      if (scope && !scope.has(`${attempt.model} ${u.unit}`))
        return { ok: false, reason: "scope-changed", detail: `${attempt.model} ${u.unit} was not in the authorized quote; quote again` };
      const payer = attempt.outcome === "completed" ? "customer" : "operator";
      if (u.source !== "metered" || u.quantity === undefined) {
        unresolved = true;
        const usageSource = u.source === "estimated" && u.quantity !== undefined ? "estimated" : "missing";
        lines.push({ attemptId: attempt.attemptId, model: attempt.model, unit: u.unit, usageSource, billedQuantity: null, retailUsd: null, payer });
        continue;
      }
      if (!Number.isSafeInteger(u.quantity) || u.quantity < 0)
        return { ok: false, reason: "invalid-usage", detail: `${attempt.attemptId} ${u.unit}: ${u.quantity}` };
      const rate = lookupRate(catalog, auth.rateVersion, attempt.model, u.unit, { allowFixtures: true });
      if (!rate.ok) return { ok: false, reason: "rate-unavailable", detail: `${attempt.model} ${u.unit}: ${rate.reason}` };
      const retail = mul(rate.retailPerUnit, fromInteger(u.quantity));
      (payer === "customer" ? customer : operator).push(retail);
      lines.push({
        attemptId: attempt.attemptId, model: attempt.model, unit: u.unit, usageSource: u.source,
        billedQuantity: u.quantity, retailUsd: toExactString(retail), payer: isZero(retail) ? "none" : payer,
      });
    }
    if (attempt.outcome === "completed") {
      // Historical authorizations did not record a unit scope. Keep their
      // historical pricing rules, while requiring some actual usage evidence.
      const prefix = `${attempt.model} `;
      for (const pair of Array.from(scope ?? [])) {
        if (!pair.startsWith(prefix)) continue;
        const unit = pair.slice(prefix.length);
        if (seenUnits.has(unit)) continue;
        unresolved = true;
        lines.push({ attemptId: attempt.attemptId, model: attempt.model, unit, usageSource: "missing", billedQuantity: null, retailUsd: null, payer: "customer" });
      }
      if (lines.length === lineStart) unresolved = true;
    }
  }

  const cap = parseExact(auth.capRetailUsd);
  const actual = sum(customer);
  const charged = unresolved ? ZERO : cmp(actual, cap) > 0 ? cap : actual;
  const overCap = unresolved ? ZERO : sub(actual, charged);
  const absorbed = add(sum(operator), overCap);
  return {
    ok: true,
    receipt: Object.freeze({
      accountingEventId: auth.accountingEventId,
      logicalJobId: auth.logicalJobId,
      rateVersion: auth.rateVersion,
      quoteBasis: {
        models: [...auth.models].sort(),
        scope: auth.scope ? [...auth.scope].sort() : undefined,
        quotedRetailUsd: auth.quotedRetailUsd,
        estimate: auth.estimate,
      },
      status: unresolved ? "unresolved" : isZero(charged) ? "released" : "settled",
      lines,
      capRetailUsd: auth.capRetailUsd,
      chargedRetailUsd: toExactString(charged),
      releasedRetailUsd: toExactString(unresolved ? ZERO : sub(cap, charged)),
      absorbedRetailUsd: toExactString(absorbed),
      neuronTelemetry,
    }),
  };
}

function catalogUnits(catalog: Catalog, version: string, model: string): string[] {
  const card = catalog.cards.find((c) => c.version === version);
  return card ? card.entries.filter((e) => e.model === model).map((e) => e.unit) : [];
}

function sameQuoteBasis(a: Receipt["quoteBasis"], b: Receipt["quoteBasis"]) {
  return a !== undefined && b !== undefined && a.quotedRetailUsd === b.quotedRetailUsd && a.estimate === b.estimate
    && JSON.stringify(a.models) === JSON.stringify(b.models) && JSON.stringify(a.scope) === JSON.stringify(b.scope);
}

/**
 * One receipt per logical job and accounting event, and each refund once.
 * An unresolved receipt may finalize under the same authorization. A final
 * receipt stays immutable on replay.
 */
export class SettlementBook {
  private receipts = new Map<string, Receipt>();
  private eventsByJob = new Map<string, string>();
  private refunds = new Map<string, { accountingEventId: string; amountUsd: string }>();

  complete(receipt: Receipt): { receipt: Receipt; duplicate: boolean } {
    const event = this.eventsByJob.get(receipt.logicalJobId) ?? receipt.accountingEventId;
    const prior = this.receipts.get(event);
    if (prior) {
      const canFinalize = prior.status === "unresolved" && receipt.status !== "unresolved"
        && prior.accountingEventId === receipt.accountingEventId && prior.logicalJobId === receipt.logicalJobId
        && prior.rateVersion === receipt.rateVersion && prior.capRetailUsd === receipt.capRetailUsd
        && sameQuoteBasis(prior.quoteBasis, receipt.quoteBasis);
      if (!canFinalize) return { receipt: prior, duplicate: true };
    }
    this.receipts.set(receipt.accountingEventId, receipt);
    this.eventsByJob.set(receipt.logicalJobId, receipt.accountingEventId);
    return { receipt, duplicate: false };
  }

  refund(accountingEventId: string, refundId: string, amountUsd: string):
    | { ok: true; duplicate: boolean; refundedUsd: string }
    | { ok: false; reason: "unknown-event" | "exceeds-charge" | "refund-id-reused" } {
    const prior = this.refunds.get(refundId);
    if (prior) {
      if (prior.accountingEventId !== accountingEventId || prior.amountUsd !== amountUsd) return { ok: false, reason: "refund-id-reused" };
      return { ok: true, duplicate: true, refundedUsd: this.refundedFor(accountingEventId) };
    }
    const receipt = this.receipts.get(accountingEventId);
    if (!receipt) return { ok: false, reason: "unknown-event" };
    const after = add(parseExact(this.refundedFor(accountingEventId)), parseExact(amountUsd));
    if (cmp(after, parseExact(receipt.chargedRetailUsd)) > 0) return { ok: false, reason: "exceeds-charge" };
    this.refunds.set(refundId, { accountingEventId, amountUsd });
    return { ok: true, duplicate: false, refundedUsd: toExactString(after) };
  }

  refundedFor(accountingEventId: string): string {
    const amounts: Exact[] = [];
    this.refunds.forEach((r) => {
      if (r.accountingEventId === accountingEventId) amounts.push(parseExact(r.amountUsd));
    });
    return toExactString(sum(amounts));
  }

  all(): Receipt[] {
    return Array.from(this.receipts.values());
  }
}

/** A receipt from before the catalog existed has no rate version: it is shown as such, never re-priced. */
export function describeHistoricalReceipt(r: { rateVersion?: string | null; credits?: number }): { kind: "catalog"; rateVersion: string } | { kind: "legacy-unversioned"; credits?: number } {
  return r.rateVersion ? { kind: "catalog", rateVersion: r.rateVersion } : { kind: "legacy-unversioned", credits: r.credits };
}
