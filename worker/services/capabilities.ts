/**
 * Environment capability inventory (#132).
 *
 * One status per capability for the deployment it runs on, derived from the
 * sources that already decide whether a request may run: the provider
 * register (providers.ts), the adapter registry and its required settings
 * (adapters.ts), the price table (pricing.ts) and the Stripe/sign-in settings.
 * Images and 3D from a prompt are gated by this inventory
 * (generation-authorization.ts). Every other route keeps its own checks.
 *
 * States, evaluated in this order:
 * - disabled (runtime_not_permitted): the first-party execution policy (#372)
 *   refuses the provider here. Checked first, since it overrides the rest.
 * - disabled (no_machine): it runs only on a machine Scenographist operates,
 *   and none is ready here (#1143). Expected until machines are approved, so
 *   it is not "unconfigured". Checked before the reasons below, so stills name
 *   the machine first and "not offered yet" once one is ready.
 * - disabled: switched off on purpose (terms not cleared or blocked, not
 *   offered yet, or no approved price). Each of these is a refusal a route
 *   already enforces, so "disabled" never describes something that would run.
 * - unconfigured: a setting or binding this environment needs is absent.
 * - disabled (model_retired, model_not_allowed): the binding is present but
 *   the model it would be asked for is retired or not on the assistance model
 *   list (assistanceModels.ts). Checked after the binding, so an absent
 *   binding keeps its own reason, as the breakdown route does.
 * - unavailable: configured and allowed, but its provider is failing now
 *   (its last FAILING_RUN finished jobs in the last FAILING_WINDOW_MS failed).
 * - available.
 *
 * The public view carries ids, states, reason codes, timestamps and a fixed
 * message; it never carries a setting's name or value. The admin view adds the
 * names (never the values) of what a capability needs.
 */
import { unusableCheckoutSettings, usableWebhookSecret } from "./stripe";
import type { Env } from "../env";
import { adaptersForKind, adapterProblem, type ProviderAdapter } from "./adapters";
import { providerEntry, providerEnded, isProviderId, type ProviderId } from "./providers";
import { approvedCeiling, priceTable, studioJobs } from "./pricing";
import { executionRefused } from "./executionPolicy";
import "./adapters";
import { assistanceModelDecision, type AssistanceRole } from "./assistanceModels";
import { BREAKDOWN_MODEL, BREAKDOWN_VISION_MODEL } from "./breakdown";
import { machineReady } from "./fleet/registry";

export const CAPABILITY_CONTRACT = "scenographist.capabilities/v1";

export type CapabilityState = "available" | "disabled" | "unconfigured" | "unavailable";
export type CapabilityArea = "billing" | "generation" | "analysis" | "first-party" | "sign-in";
export type CapabilityReason =
  | "ok"
  | "terms_blocked"
  | "terms_unconfirmed"
  | "not_offered"
  | "price_missing"
  | "ceiling_missing"
  | "setting_missing"
  | "binding_missing"
  | "model_retired"
  | "model_not_allowed"
  | "runtime_not_permitted"
  | "no_machine"
  | "provider_ended"
  | "provider_failing"
  /** An operator paused it (#1329, switches.ts). */
  | "paused";

export interface Capability {
  id: string;
  area: CapabilityArea;
  label: string;
  state: CapabilityState;
  reason: CapabilityReason;
  /** Fixed text safe to show anyone. */
  message: string;
  /** When the current state began, where known (ISO); null otherwise. */
  since: string | null;
  /** The approved price of one run. Only on an available capability that asks for confirmation. */
  credits?: number;
}
export interface CapabilityDetail extends Capability {
  provider: ProviderId | "stripe" | "google" | "x" | null;
  /** Names of settings or bindings the capability needs. Never values. */
  requires: string[];
  /** Names from `requires` that are absent here. */
  missing: string[];
}
export interface CapabilityInventory<C extends Capability = Capability> {
  contract: typeof CAPABILITY_CONTRACT;
  environment: string;
  checkedAt: string;
  capabilities: C[];
}

/** A failed run that counts towards "provider failing". */
export interface ProviderRun {
  provider: string;
  status: "succeeded" | "failed";
  finishedAt: string;
}

export const FAILING_RUN = 3;
export const FAILING_WINDOW_MS = 30 * 60 * 1000;

const KIND_LABEL: Record<string, string> = {
  prompt: "3D generation from a prompt",
  object: "Object generation",
  world: "World generation",
  segmentation: "Split into parts",
  image_layout: "Image to layout",
};
/** Kinds the route refuses without an approved price row (imageLayout.ts, parts.ts, generation.ts). */
const PRICE_REQUIRED = new Set(["image_layout", "segmentation", "prompt"]);

/** Kinds with a provisional price, off until studioJobs is approved (pricing.ts, jobs.ts). */
const PRICED_JOBS = new Set(["object", "world"]);

const MACHINE = "A render machine";

const MESSAGE: Record<CapabilityReason, (label: string, manual?: string) => string> = {
  ok: (l) => `${l} is available.`,
  terms_blocked: (l) => `${l} is switched off.`,
  terms_unconfirmed: (l) => `${l} is not offered yet.`,
  not_offered: (l) => `${l} is not offered yet.`,
  price_missing: (l) => `${l} is not offered yet.`,
  ceiling_missing: (l) => `${l} is not offered yet.`,
  setting_missing: (l) => `${l} is not set up here yet.`,
  binding_missing: (l) => `${l} is not set up here yet.`,
  // Only analysis capabilities carry these three; each names the manual path.
  model_retired: (l, manual = "write it by hand") => `${l} is not offered yet. You can still ${manual}.`,
  model_not_allowed: (l, manual = "write it by hand") => `${l} is not offered yet. You can still ${manual}.`,
  runtime_not_permitted: (l, manual = "write it by hand") => `${l} does not run here. You can still ${manual}.`,
  no_machine: (l, manual) => l === MACHINE ? "No render machine is ready here." : `${l} needs a machine we run, and none is ready here.${manual ? ` You can still ${manual}.` : ""}`,
  provider_ended: (l, manual) => `${l} has ended.${manual ? ` You can still ${manual}.` : ""}`,
  paused: (l) => `${l} is paused.`,
  provider_failing: (l) => `${l} is temporarily unavailable. Try again later.`,
};

type Spec = Omit<CapabilityDetail, "state" | "reason" | "message" | "since" | "missing"> & {
  /** Product decision that keeps it off, with the date it was recorded. */
  off?: { reason: "provider_ended" | "terms_blocked" | "terms_unconfirmed" | "not_offered" | "price_missing" | "ceiling_missing"; since: string | null };
  bindings?: string[];
  /** Model the binding would be asked for (assistanceModels.ts); checked once the binding is present. */
  model?: { id: string; role: AssistanceRole };
  /** Runs only on a machine Scenographist operates. */
  machine?: true;
  /** What the person can do instead, after "You can still". */
  manual?: string;
};

function providerOff(id: ProviderId, at: number): Spec["off"] {
  const entry = providerEntry(id);
  if (providerEnded(id, at)) return { reason: "provider_ended", since: entry.endsOn! };
  if (entry.termsStatus === "blocked") return { reason: "terms_blocked", since: entry.checkedOn };
  if (entry.termsStatus !== "confirmed" && !entry.shipped)
    return { reason: "terms_unconfirmed", since: entry.checkedOn };
  return undefined;
}

function adapterRequires(a: ProviderAdapter): string[] {
  return [a.secret, a.endpoint, a.hostAccess ? "PUBLIC_ORIGIN" : undefined, a.hostAccess ? "SESSION_SECRET" : undefined].filter(
    (n): n is string => !!n,
  );
}

function specs(at: number): Spec[] {
  const list: Spec[] = [
    { id: "billing.checkout", area: "billing", label: "Payment", provider: "stripe", requires: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] },
    { id: "billing.webhook", area: "billing", label: "Subscription sync", provider: "stripe", requires: ["STRIPE_WEBHOOK_SECRET"] },
  ];
  const kinds = Object.keys(KIND_LABEL);
  for (const kind of kinds) {
    const hosts = adaptersForKind(kind).sort((x, y) => x.provider.localeCompare(y.provider));
    for (const a of hosts) {
      const off =
        providerOff(a.provider, at) ??
        (PRICE_REQUIRED.has(kind) && !priceTable.some((r) => r.kind === kind && r.provider === a.provider)
          ? { reason: "price_missing" as const, since: null }
          : undefined);
      list.push({
        id: `generation.${kind}.${a.provider}`,
        area: "generation",
        // Two providers for one kind are told apart by the provider's name.
        label: hosts.length > 1 ? `${KIND_LABEL[kind]} (${providerEntry(a.provider).doc})` : KIND_LABEL[kind],
        provider: a.provider,
        requires: adapterRequires(a),
        off,
        ...(kind === "world" ? { manual: "add a scan of your own" } : {}),
      });
    }
  }
  const image = priceTable.find((r) => r.kind === "image" && r.provider === "workersai");
  const imagePrice = image && Number.isSafeInteger(image.credits) && image.credits > 0 ? image.credits : undefined;
  list.push(
    {
      id: "generation.image",
      area: "generation",
      label: "Image generation from a message",
      provider: "workersai",
      requires: ["AI"],
      bindings: ["AI"],
      off: providerOff("workersai", at) ?? (!imagePrice ? { reason: "price_missing", since: null } : approvedCeiling() ? undefined : { reason: "ceiling_missing", since: null }),
      credits: imagePrice,
    },
    {
      id: "generation.video",
      area: "generation",
      label: "Video generation",
      provider: null,
      requires: [],
      off: { reason: "not_offered", since: null },
    },
    {
      id: "analysis.breakdown",
      area: "analysis",
      label: "Brief breakdown",
      provider: "workersai",
      requires: ["AI"],
      bindings: ["AI"],
      model: { id: BREAKDOWN_MODEL, role: "structured-text" },
      off: providerOff("workersai", at),
    },
    {
      id: "analysis.reference-images",
      area: "analysis",
      label: "Reading reference images",
      provider: "workersai-vision",
      requires: ["AI"],
      bindings: ["AI"],
      model: { id: BREAKDOWN_VISION_MODEL, role: "vision" },
      off: providerOff("workersai-vision", at),
    },
    // Read by fixed rules (ruleProposal.ts), so it needs no binding, model or setting.
    { id: "analysis.commands", area: "analysis", label: "Reading simple written changes", provider: null, requires: [] },
    // Nothing takes a request for the next three yet (#391, #1112), with or without a machine.
    { id: "inference.first-party", area: "first-party", label: "Running our own models", provider: null, requires: [], machine: true, off: { reason: "not_offered", since: null } },
    { id: "render.still", area: "first-party", label: "Rendering a still", provider: null, requires: [], machine: true, off: { reason: "not_offered", since: null }, manual: "frame the shot in the manual preview" },
    { id: "render.sequence", area: "first-party", label: "Rendering a sequence", provider: null, requires: [], machine: true, off: { reason: "not_offered", since: null } },
    { id: "render.machine", area: "first-party", label: MACHINE, provider: null, requires: [], machine: true },
    { id: "sign-in.google", area: "sign-in", label: "Google sign-in", provider: "google", requires: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] },
    { id: "sign-in.x", area: "sign-in", label: "X sign-in", provider: "x", requires: ["X_CLIENT_ID", "X_CLIENT_SECRET"] },
    {
      id: "sign-in.recovery",
      area: "sign-in",
      label: "Password recovery by email",
      provider: null,
      requires: ["AUTH_EMAIL", "AUTH_EMAIL_FROM", "PUBLIC_ORIGIN"],
      bindings: ["AUTH_EMAIL"],
    },
  );
  return list;
}

function present(env: Env, name: string): boolean {
  const value = (env as unknown as Record<string, unknown>)[name];
  return typeof value === "string" ? value.trim().length > 0 : value != null;
}

/** Providers whose last FAILING_RUN finished runs inside the window all failed, with the first of them. */
export function failingProviders(runs: ProviderRun[], at: number): Map<string, string> {
  const byProvider = new Map<string, ProviderRun[]>();
  for (const r of runs) {
    if (at - Date.parse(r.finishedAt) > FAILING_WINDOW_MS) continue;
    byProvider.set(r.provider, [...(byProvider.get(r.provider) ?? []), r]);
  }
  const failing = new Map<string, string>();
  for (const [provider, list] of byProvider) {
    const latest = list.sort((a, b) => b.finishedAt.localeCompare(a.finishedAt)).slice(0, FAILING_RUN);
    if (latest.length === FAILING_RUN && latest.every((r) => r.status === "failed"))
      failing.set(provider, latest[latest.length - 1].finishedAt);
  }
  return failing;
}

/** Pure evaluation: the same env and runs always give the same inventory. */
export function evaluateCapabilities(
  env: Env,
  runs: ProviderRun[] = [],
  at: Date = new Date(),
  machine = false,
): CapabilityInventory<CapabilityDetail> {
  const failing = failingProviders(runs, at.getTime());
  const capabilities = specs(at.getTime()).map((s): CapabilityDetail => {
    const missing = s.id === "billing.checkout" ? unusableCheckoutSettings(env)
      : s.id === "billing.webhook" ? s.requires.filter(() => !usableWebhookSecret(env.STRIPE_WEBHOOK_SECRET))
      : s.requires.filter((n) => !present(env, n));
    let state: CapabilityState, reason: CapabilityReason, since: string | null = null;
    let decision: ReturnType<typeof assistanceModelDecision>;
    const refused = !!s.provider && isProviderId(s.provider) && executionRefused(env, s.provider);
    if (refused) [state, reason] = ["disabled", "runtime_not_permitted"];
    else if (s.machine && !machine) [state, reason] = ["disabled", "no_machine"];
    else if (s.off) [state, reason, since] = ["disabled", s.off.reason, s.off.since];
    else if (missing.length)
      [state, reason] = ["unconfigured", missing.some((n) => s.bindings?.includes(n)) ? "binding_missing" : "setting_missing"];
    // The same order as quoteJob: a missing key is named first.
    else if (PRICED_JOBS.has(s.id.split(".")[1]) && s.area === "generation" && !studioJobs.approved)
      [state, reason] = ["disabled", "price_missing"];
    else if (PRICED_JOBS.has(s.id.split(".")[1]) && s.area === "generation" && studioJobs.charge && !approvedCeiling())
      [state, reason] = ["disabled", "ceiling_missing"];
    else if (s.model && !(decision = assistanceModelDecision(s.model.id, s.model.role)).ok)
      [state, reason] = ["disabled", decision.reason];
    // A breakdown is charged like a Studio job (#1079).
    else if (s.model && !studioJobs.approved) [state, reason] = ["disabled", "price_missing"];
    else if (s.model && studioJobs.charge && !approvedCeiling()) [state, reason] = ["disabled", "ceiling_missing"];
    else if (s.provider && failing.has(s.provider))
      [state, reason, since] = ["unavailable", "provider_failing", failing.get(s.provider)!];
    else [state, reason] = ["available", "ok"];
    const { off: _off, bindings: _b, model: _m, machine: _h, manual, credits, ...rest } = s;
    return { ...rest, ...(credits && state === "available" ? { credits } : {}), state, reason, since, missing, message: refused && s.area === "generation" ? `${s.label} does not run here.` : MESSAGE[reason](s.label, manual) };
  });
  return {
    contract: CAPABILITY_CONTRACT,
    environment: env.ENVIRONMENT || "unknown",
    checkedAt: at.toISOString(),
    capabilities,
  };
}

/** The public view: drops provider and setting names. */
export function publicInventory(inv: CapabilityInventory<CapabilityDetail>): CapabilityInventory {
  return {
    ...inv,
    capabilities: inv.capabilities.map(({ id, area, label, state, reason, message, since, credits }) => ({
      id,
      area,
      label,
      state,
      reason,
      message,
      since,
      ...(credits ? { credits } : {}),
    })),
  };
}

/** Recent finished provider runs, newest first; no user, prompt or error text. */
export async function recentProviderRuns(env: Env, at: Date = new Date()): Promise<ProviderRun[]> {
  const after = new Date(at.getTime() - FAILING_WINDOW_MS).toISOString();
  const { results } = await env.DB.prepare(
    "SELECT provider, status, finished_at AS finishedAt FROM generation_jobs " +
      "WHERE provider IS NOT NULL AND status IN ('succeeded','failed') AND finished_at >= ? " +
      "ORDER BY finished_at DESC LIMIT 200",
  )
    .bind(after)
    .all<ProviderRun>();
  return results.filter((r) => isProviderId(r.provider));
}

export async function capabilityInventory(env: Env, at: Date = new Date()) {
  const [runs, machine] = await Promise.all([recentProviderRuns(env, at), machineReady(env, at.getTime())]);
  return evaluateCapabilities(env, runs, at, machine);
}

/* ---------------------------------------------------------------------------
 * Admin overview section (#132): the same inventory, admin view
 * ------------------------------------------------------------------------ */

export interface AdminCapabilities {
  contract: typeof CAPABILITY_CONTRACT;
  environment: string;
  checkedAt: string;
  /** How many capabilities are in each state. */
  counts: Record<CapabilityState, number>;
  /**
   * False when recent provider runs could not be read: settings-based states
   * are still exact, but "unavailable" (provider failing) cannot be shown.
   */
  providerRunsRead: boolean;
  /** Admin detail: setting and binding names only, never values. */
  capabilities: AdminCapability[];
  /**
   * Billing rows only. "available" means the settings are present; whether
   * Stripe has ever reached this deployment is told apart by `verifiedAt`.
   * False when the event ledger could not be read (then `verifiedAt` is absent).
   */
  billingEvidenceRead: boolean;
  /** Available capabilities with no verification on record (billing only). */
  unverified: string[];
}

/**
 * A capability with, for billing, the newest evidence that it worked here:
 * a signed Stripe event this deployment verified and acted on (#199 ledger,
 * kept STRIPE_EVENT_RETENTION_DAYS). Null: none on record. Absent: not tracked.
 */
export type AdminCapability = CapabilityDetail & { verifiedAt?: string | null };

/** Days the Stripe event ledger keeps receipts (routes/billing.ts). */
export const BILLING_EVIDENCE_DAYS = 30;

/** Newest verified Stripe events: any type (webhook), and completed checkouts. */
async function billingEvidence(env: Env): Promise<{ webhook: string | null; checkout: string | null }> {
  const row = await env.DB.prepare(
    `SELECT MAX(processed_at) AS webhook,
            MAX(CASE WHEN type = 'checkout.session.completed' THEN processed_at END) AS checkout
       FROM stripe_events`,
  ).first<{ webhook: string | null; checkout: string | null }>();
  return { webhook: row?.webhook ?? null, checkout: row?.checkout ?? null };
}

/**
 * The admin overview's "capabilities" section. `disabled` is a product
 * decision and never degrades the section; `unconfigured` (this environment is
 * missing a setting or binding) and `unavailable` (a provider failing now) do.
 * sourceAsOf is the newest provider run the evaluation read, or null when
 * none finished inside the window: settings are read live at checkedAt.
 */
export async function adminCapabilitySection(
  env: Env,
  nowMs: number,
): Promise<{ data: AdminCapabilities; degraded: string | null; sourceAsOf: string | null }> {
  const at = new Date(nowMs);
  let runs: ProviderRun[] = [];
  let providerRunsRead = true;
  try {
    runs = await recentProviderRuns(env, at);
  } catch (err) {
    providerRunsRead = false;
    console.error("Capability inventory: provider runs unreadable:", (err as Error)?.message ?? "unknown");
  }
  const inv = evaluateCapabilities(env, runs, at);
  let evidence: { webhook: string | null; checkout: string | null } | null = null;
  try {
    evidence = await billingEvidence(env);
  } catch (err) {
    console.error("Capability inventory: billing evidence unreadable:", (err as Error)?.message ?? "unknown");
  }
  const capabilities: AdminCapability[] = inv.capabilities.map((c) => {
    if (!evidence || c.area !== "billing") return c;
    return { ...c, verifiedAt: c.id === "billing.checkout" ? evidence.checkout : evidence.webhook };
  });
  const unverified = capabilities.filter((c) => c.state === "available" && c.verifiedAt === null).map((c) => c.id);
  const counts: Record<CapabilityState, number> = { available: 0, disabled: 0, unconfigured: 0, unavailable: 0 };
  for (const c of inv.capabilities) counts[c.state]++;
  const reasons = [
    counts.unconfigured ? `${counts.unconfigured} capability(ies) not configured in this environment` : null,
    counts.unavailable ? `${counts.unavailable} capability(ies) unavailable: provider failing` : null,
    providerRunsRead ? null : "recent provider runs could not be read; provider failures are not shown",
  ].filter((r): r is string => r !== null);
  const newest = runs.reduce<string | null>((max, r) => (max === null || r.finishedAt > max ? r.finishedAt : max), null);
  return {
    data: { ...inv, capabilities, counts, providerRunsRead, billingEvidenceRead: evidence !== null, unverified },
    degraded: reasons.length ? reasons.join("; ") : null,
    sourceAsOf: newest,
  };
}
