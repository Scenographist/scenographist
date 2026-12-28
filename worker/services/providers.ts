/**
 * Provider register (#8): one entry per third-party generation provider, keyed
 * by the id written to generation_jobs.provider. Each entry points at its
 * heading in docs/providers.md, which holds the sources, clauses and prices.
 *
 * Rule: no provider adapter is merged into the Worker until its id has a row
 * with status confirmed. The one exception is Meshy, which shipped before the
 * register existed; it keeps running while unconfirmed and stops when blocked.
 * Any other provider must be confirmed before a job may start (assertProvider).
 */
import { serviceUnavailable, capabilityRefused } from "../lib/errors";

export type TermsStatus = "confirmed" | "unconfirmed" | "blocked";

export interface ProviderEntry {
  termsStatus: TermsStatus;
  /** ISO date the primary sources were read. */
  checkedOn: string;
  /** Heading in docs/providers.md. */
  doc: string;
  /** Shipped before the register: runs while unconfirmed, refused when blocked. */
  shipped?: boolean;
  /** ISO date from which the provider takes no more work (UTC). New jobs are refused from then on. */
  endsOn?: string;
}

export const providers = {
  meshy: {
    termsStatus: "unconfirmed",
    checkedOn: "2026-12-04",
    doc: "Meshy",
    shipped: true,
  },
  // Confirmed by the product owner on 2026-12-04: commercial use of output
  // for subscribers is allowed (recorded in docs/providers.md).
  tripo: { termsStatus: "confirmed", checkedOn: "2026-12-04", doc: "Tripo" },
  worldlabs: {
    termsStatus: "confirmed",
    checkedOn: "2026-12-04",
    doc: "World Labs World API",
    endsOn: "2027-01-08",
  },
  // Workers AI text model behind the brief breakdown (#6). Shipped before the
  // register, so it keeps running while its row is unconfirmed.
  workersai: {
    termsStatus: "unconfirmed",
    checkedOn: "2026-12-04",
    doc: "Workers AI models",
    shipped: true,
  },
  // Mistral Small 3.1 on Workers AI reads reference images for the breakdown
  // (#6). Apache2.0 is verified at primary sources (2026-12-08), but account
  // permission/live deployment remains unconfirmed; references stay stored-only.
  "workersai-vision": {
    termsStatus: "unconfirmed",
    checkedOn: "2026-12-08",
    doc: "Workers AI vision model (Mistral Small 3.1)",
  },
  // SAM 3D Objects (#31) on our own GPU worker, for image to layout. The model
  // licence row in docs/providers.md was read at source; the hosting choice
  // (RunPod Serverless) and the gated checkpoint download are not yet signed
  // off, so this stays unconfirmed and assertProvider refuses it until the
  // owner confirms. It also needs SAM3D_ENDPOINT, SAM3D_API_KEY, PUBLIC_ORIGIN.
  sam3d: { termsStatus: "unconfirmed", checkedOn: "2026-12-07", doc: "SAM 3D Objects" },
} as const satisfies Record<string, ProviderEntry>;

export type ProviderId = keyof typeof providers;

const overrides = new Map<string, ProviderEntry>();
/** Test-only: replace a register entry. Returns a function that restores it. */
export function overrideProvider(id: ProviderId, entry: ProviderEntry) {
  overrides.set(id, entry);
  return () => overrides.delete(id);
}

/** The entry in force for a provider (a test override, else the register). */
export function providerEntry(id: ProviderId): ProviderEntry {
  return overrides.get(id) ?? providers[id];
}

export function isProviderId(value: string): value is ProviderId {
  return Object.hasOwn(providers, value);
}

/** Whether a provider has stopped taking work. A job already running may still be read back. */
export const providerEnded = (id: string, at: number = Date.now()): boolean => {
  const ends = isProviderId(id) ? providerEntry(id).endsOn : undefined;
  return ends !== undefined && at >= Date.parse(ends);
};

/** 503 before a new job is written, quoted or sent to a provider that has ended (#1111). */
export function assertProviderOpen(id: ProviderId, kind: string): void {
  if (providerEnded(id))
    throw capabilityRefused(`${providerEntry(id).doc} has ended. Nothing was submitted or charged.`, `generation.${kind}.${id}`, "provider_ended");
}

/**
 * Throws the existing 503 when a provider may not run: blocked always; a
 * provider that did not ship before the register unless its row is confirmed.
 */
export function assertProvider(
  id: string,
  register: Record<string, ProviderEntry> = providers,
  /** Job kind, to name the capability in the refusal (#132). */
  kind?: string,
): void {
  const capability = kind ? `generation.${kind}.${id}` : null;
  const entry = (register === providers ? overrides.get(id) : undefined) ?? register[id];
  if (!entry) throw serviceUnavailable(`Provider ${id} is not in the register`);
  if (entry.termsStatus === "blocked")
    throw capabilityRefused(
      `${entry.doc} is blocked by its terms (see docs/providers.md)`,
      capability,
      "terms_blocked",
    );
  if (entry.termsStatus !== "confirmed" && !entry.shipped)
    throw capabilityRefused(
      `${entry.doc} is not cleared yet: its terms are ${entry.termsStatus} (see docs/providers.md)`,
      capability,
      "terms_unconfirmed",
    );
}
