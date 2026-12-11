/**
 * Versioned list of the Workers AI models that brief assistance may call (#6).
 *
 * Every model id the breakdown sends to the AI binding must be on this list
 * with status "available", and the runtime policy must allow its host.
 * Anything else fails closed before a run is stored, quoted or dispatched:
 * - an id that is not on the list: model_not_allowed;
 * - an id that is on the list but retired at the catalog: model_retired;
 * - an id listed for another role (text vs vision): model_not_allowed;
 * - an entry whose status is anything but "available" or "retired": model_not_allowed;
 * - a host the runtime policy does not allow, or a policy that cannot answer:
 *   runtime_not_permitted.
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

export const ASSISTANCE_MODEL_LIST_VERSION = "2026-12-12.1";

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
const DEPRECATIONS_2026_05 = "https://developers.cloudflare.com/changelog/post/2026-05-08-planned-model-deprecations/";
const DEPRECATIONS_2026_11 = "https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/";
const ERRORS_PAGE = "https://developers.cloudflare.com/workers-ai/platform/errors/";
const VISION_MODEL_PAGE = "https://developers.cloudflare.com/workers-ai/models/mistral-small-3.1-24b-instruct/";

export const assistanceModels: readonly AssistanceModelEntry[] = [
  {
    id: "@cf/meta/llama-3.1-8b-instruct",
    role: "structured-text",
    host: "workers-ai",
    provider: "workersai",
    status: "retired",
    retiredOn: "2026-05-30",
    evidence: {
      checkedOn: "2026-12-12",
      sources: [MODELS_PAGE, DEPRECATIONS_2026_05, ERRORS_PAGE],
      note: "Listed under 'Models deprecated on May 30, 2026' in the 2026-05-08 changelog; the errors page gives HTTP 410, code 5028, for a deprecated model. Rechecked 2026-12-12.",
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
      checkedOn: "2026-12-12",
      sources: [MODELS_PAGE, VISION_MODEL_PAGE, DEPRECATIONS_2026_11],
      note: "Model page shows no planned deprecation and it is absent from the 2026-11-05 deprecation list. Its register row stays unconfirmed, so assertProvider still refuses it. Rechecked 2026-12-12.",
    },
  },
];

export type ModelDecision =
  | { ok: true; entry: AssistanceModelEntry }
  | { ok: false; reason: "model_retired" | "model_not_allowed" | "runtime_not_permitted"; detail: string };

/**
 * Runtime policy seam. S01 owns the runtime policy (#372); until it publishes
 * an interface, this local adapter stands in. It follows the 2026-12-12 draft
 * amendment on #372 and the #6 replacement milestone: a Workers AI binding is
 * hosted model execution, so no hosted host is allowed and a configured
 * binding yields zero model calls. Manual and deterministic authoring stay.
 * The earlier adapter (local-adapter/1, Workers AI allowed) is kept only so
 * tests can model a deployment whose owner re-allows a host.
 */
export interface AssistanceRuntimePolicy {
  version: string;
  allowsHost(host: string, role: AssistanceRole): boolean;
}
export const localRuntimePolicy: AssistanceRuntimePolicy = {
  version: "local-adapter/2 (#372 draft 2026-12-12: no hosted inference)",
  allowsHost: () => false,
};
/** Test-only: the superseded adapter that allowed Workers AI. Never the default. */
export const workersAiAllowedPolicy: AssistanceRuntimePolicy = {
  version: "local-adapter/1 (superseded)",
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
  // Anything the list does not spell out exactly is refused, never treated as available.
  if (entry.status !== "available" && entry.status !== "retired")
    return { ok: false, reason: "model_not_allowed", detail: `unrecognised catalog status ${JSON.stringify(entry.status)}` };
  let allowed = false;
  try {
    allowed = policy.allowsHost(entry.host, role) === true;
  } catch {
    allowed = false;
  }
  if (!allowed)
    return { ok: false, reason: "runtime_not_permitted", detail: `host ${entry.host} is not allowed by runtime policy ${policy.version}` };
  if (entry.status === "retired")
    return { ok: false, reason: "model_retired", detail: `retired on ${entry.retiredOn} per the catalog read on ${entry.evidence.checkedOn}` };
  return { ok: true, entry };
}

/** What a person can do instead when assistance is refused. Fixed text, safe to show anyone. */
export const MANUAL_NEXT_STEP = "Write the breakdown rows by hand; nothing was charged.";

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
