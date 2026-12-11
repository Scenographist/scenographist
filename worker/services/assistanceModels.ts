/**
 * Versioned list of the Workers AI models that brief assistance may call (#6).
 *
 * Every model id the breakdown sends to the AI binding must be on this list
 * with status "available", and the runtime policy must allow its host.
 * Anything else fails closed before a run is stored, quoted or dispatched:
 * - an id that is not on the list: model_not_allowed;
 * - an id that is on the list but retired at the catalog: model_retired;
 * - an id listed for another role (text vs vision): model_not_allowed;
 * - a host the runtime policy does not allow: model_not_allowed.
 *
 * The evidence column is what the hosted catalog said on the date given. It is
 * a record, not a live lookup: the list changes only by a reviewed edit that
 * bumps ASSISTANCE_MODEL_LIST_VERSION. Choosing a replacement for a retired
 * model is the owner's decision, so the selected text model stays the
 * configured one and is refused until that decision is recorded here.
 * Sources and the candidate comparison: docs/assistance-models.md.
 */
import type { ProviderId } from "./providers";
import { priceFor } from "./pricing";

export const ASSISTANCE_MODEL_LIST_VERSION = "2026-12-11.1";

export type AssistanceRole = "structured-text" | "vision";
export type CatalogStatus = "available" | "retired";

export interface AssistanceModelEntry {
  id: string;
  role: AssistanceRole;
  /** Where the model runs. Only "workers-ai" is a Cloudflare-hosted model. */
  host: "workers-ai";
  /** Provider register row it is charged and gated under (providers.ts, pricing.ts). */
  provider: ProviderId;
  status: CatalogStatus;
  /** Catalog retirement date (ISO), when status is retired. */
  retiredOn: string | null;
  evidence: {
    checkedOn: string;
    /** Official catalog pages read on checkedOn. */
    sources: string[];
    note: string;
  };
}

const MODELS_PAGE = "https://developers.cloudflare.com/workers-ai/models/";
const CHANGELOG = "https://developers.cloudflare.com/changelog/";

export const assistanceModels: readonly AssistanceModelEntry[] = [
  {
    id: "@cf/meta/llama-3.1-8b-instruct",
    role: "structured-text",
    host: "workers-ai",
    provider: "workersai",
    status: "retired",
    retiredOn: "2026-05-30",
    evidence: {
      checkedOn: "2026-12-11",
      sources: [MODELS_PAGE, CHANGELOG],
      note: "Marked Deprecated on the models page; the 2026-05-08 changelog deprecates it on 2026-05-30. Deprecated models answer HTTP 410 (error 5028).",
    },
  },
  {
    id: "@cf/mistralai/mistral-small-3.1-24b-instruct",
    role: "vision",
    host: "workers-ai",
    provider: "workersai-vision",
    status: "available",
    retiredOn: null,
    evidence: {
      checkedOn: "2026-12-11",
      sources: [MODELS_PAGE],
      note: "Active, no deprecation notice. Its register row stays unconfirmed, so assertProvider still refuses it.",
    },
  },
];

export type ModelDecision =
  | { ok: true; entry: AssistanceModelEntry }
  | { ok: false; reason: "model_retired" | "model_not_allowed"; detail: string };

/**
 * Runtime policy seam. S01 owns the runtime policy (#372); until it publishes
 * an interface, this local adapter stands in: it allows Cloudflare-hosted
 * Workers AI models for assistance and denies every other host.
 */
export interface AssistanceRuntimePolicy {
  version: string;
  allowsHost(host: string, role: AssistanceRole): boolean;
}
export const localRuntimePolicy: AssistanceRuntimePolicy = {
  version: "local-adapter/1",
  allowsHost: (host) => host === "workers-ai",
};

let policy: AssistanceRuntimePolicy = localRuntimePolicy;
const overrides = new Map<string, AssistanceModelEntry>();
/** Test-only: replace the runtime policy. Returns a function that restores it. */
export function overrideRuntimePolicy(next: AssistanceRuntimePolicy) {
  policy = next;
  return () => void (policy = localRuntimePolicy);
}
/** Test-only: replace or add a list entry. Returns a function that restores it. */
export function overrideAssistanceModel(entry: AssistanceModelEntry) {
  overrides.set(entry.id, entry);
  return () => void overrides.delete(entry.id);
}

export function assistanceModel(id: string): AssistanceModelEntry | undefined {
  return overrides.get(id) ?? assistanceModels.find((m) => m.id === id);
}

/** Decide whether `id` may be dispatched for `role`. Pure apart from test overrides. */
export function assistanceModelDecision(id: string, role: AssistanceRole): ModelDecision {
  const entry = assistanceModel(id);
  if (!entry) return { ok: false, reason: "model_not_allowed", detail: "not on the assistance model list" };
  if (entry.role !== role) return { ok: false, reason: "model_not_allowed", detail: `listed for ${entry.role}, not ${role}` };
  if (!policy.allowsHost(entry.host, role))
    return { ok: false, reason: "model_not_allowed", detail: `host ${entry.host} is not allowed by runtime policy ${policy.version}` };
  if (entry.status === "retired")
    return { ok: false, reason: "model_retired", detail: `retired on ${entry.retiredOn} per the catalog read on ${entry.evidence.checkedOn}` };
  return { ok: true, entry };
}

/**
 * Readiness of one assistance model on a deployment, from the three checks
 * that already decide whether it can run. Each is reported on its own:
 * - binding: whether the AI binding exists here (absent is not a refusal of the model);
 * - model: the list and runtime-policy decision above;
 * - quote: whether the price table (S12's pricing.ts, read through priceFor)
 *   has a row for the model's provider. A refused model has no quote to show.
 */
export function assistanceReadiness(env: { AI?: unknown }, id: string, role: AssistanceRole) {
  const model = assistanceModelDecision(id, role);
  let quote: { state: "known"; credits: number } | { state: "unavailable"; reason: string };
  if (!model.ok) quote = { state: "unavailable", reason: model.reason };
  else
    try {
      quote = { state: "known", credits: priceFor("breakdown", model.entry.provider, "draft").credits };
    } catch {
      quote = { state: "unavailable", reason: "price_missing" };
    }
  return { binding: env.AI ? ("present" as const) : ("absent" as const), model, quote };
}
