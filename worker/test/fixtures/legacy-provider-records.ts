/**
 * Records as the retired providers left them, for the legacy-read test (#453).
 * Everything here is a literal copy: it must not import a provider adapter,
 * the live price table or the live rate card, because those are what #453
 * removes. Synthetic values, no customer data.
 */
export const LEGACY_JOBS = [
  { id: "job-legacy-meshy", kind: "object", provider: "meshy", objectId: "legacy-chair", quality: "final", credits: 30, file: "chair.glb" },
  { id: "job-legacy-tripo", kind: "object", provider: "tripo", objectId: "legacy-chair", quality: "draft", credits: 5, file: "chair-draft.glb" },
  { id: "job-legacy-world", kind: "world", provider: "worldlabs", objectId: "legacy-world", quality: "final", credits: 124, file: "world.spz" },
] as const;
/** A run that failed: the queue would offer a retry price for it. */
export const LEGACY_FAILED_JOB = { id: "job-legacy-failed", kind: "object", provider: "meshy", objectId: "legacy-chair", quality: "draft", credits: 20 } as const;

/** One stored price-card version with Workers AI rates, as JSON. */
export const LEGACY_RATE_CARD = JSON.stringify({
  version: "cf-workers-ai/2026-12-11.1",
  kind: "verified",
  effectiveFrom: "2026-12-11T00:00:00Z",
  currency: "USD",
  source: { url: "https://developers.cloudflare.com/workers-ai/platform/pricing/", docsSource: "fixture", retrievedAt: "2026-12-11", sha256: "a716330606994bcfc59da9c093c5fb3070a8ee1c1c6ba170560be7a7982731e1" },
  freeNeuronsPerDay: 10000,
  entries: [{ model: "@cf/meta/llama-3.1-8b-instruct", hosting: "cloudflare-workers-ai", unit: "input-token", per: 1_000_000, currency: "USD", cost: "0.282", neuronsPer: "25608" }],
});
/** A settled receipt that names that version, and one from before versions existed. */
export const LEGACY_RECEIPT = JSON.stringify({ accountingEventId: "evt-legacy", rateVersion: "cf-workers-ai/2026-12-11.1", status: "settled", chargedRetailUsd: "0.01" });
export const UNVERSIONED_RECEIPT = JSON.stringify({ credits: 30 });
