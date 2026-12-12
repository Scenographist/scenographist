/**
 * Verified Cloudflare Workers AI rates for the models Scenographist calls
 * today (#361). Read from Cloudflare's published pricing page; the digest is
 * of the documentation source file that renders it. These are provider costs;
 * retail is derived (cost ÷ 0.75) and never stored here. Test-only fixtures
 * live with the tests and are kind "fixture".
 */
import type { CreditConversion, RateCard } from "./rate-catalog";

export const CLOUDFLARE_WORKERS_AI_2026_12_11: RateCard = {
  version: "cf-workers-ai/2026-12-11.1",
  kind: "verified",
  effectiveFrom: "2026-12-11T00:00:00Z",
  currency: "USD",
  source: {
    url: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
    docsSource: "cloudflare/cloudflare-docs@production:src/content/docs/workers-ai/platform/pricing.mdx",
    retrievedAt: "2026-12-11",
    sha256: "a716330606994bcfc59da9c093c5fb3070a8ee1c1c6ba170560be7a7982731e1",
  },
  freeNeuronsPerDay: 10000,
  entries: [
    // Brief breakdown text, scene commands and generation text.
    { model: "@cf/meta/llama-3.1-8b-instruct", hosting: "cloudflare-workers-ai", unit: "input-token", per: 1_000_000, currency: "USD", cost: "0.282", neuronsPer: "25608" },
    { model: "@cf/meta/llama-3.1-8b-instruct", hosting: "cloudflare-workers-ai", unit: "output-token", per: 1_000_000, currency: "USD", cost: "0.827", neuronsPer: "75147" },
    // Brief breakdown with reference images.
    { model: "@cf/mistralai/mistral-small-3.1-24b-instruct", hosting: "cloudflare-workers-ai", unit: "input-token", per: 1_000_000, currency: "USD", cost: "0.351", neuronsPer: "31876" },
    { model: "@cf/mistralai/mistral-small-3.1-24b-instruct", hosting: "cloudflare-workers-ai", unit: "output-token", per: 1_000_000, currency: "USD", cost: "0.555", neuronsPer: "50488" },
    // Generated images.
    { model: "@cf/black-forest-labs/flux-1-schnell", hosting: "cloudflare-workers-ai", unit: "tile-512", per: 1, currency: "USD", cost: "0.0000528", neuronsPer: "4.80" },
    { model: "@cf/black-forest-labs/flux-1-schnell", hosting: "cloudflare-workers-ai", unit: "step", per: 1, currency: "USD", cost: "0.0001056", neuronsPer: "9.60" },
  ],
};

/**
 * The credit conversion in worker/services/pricing.ts today (US$0.02 per
 * credit). Recorded so quotes can name it, but not approved for the 25%
 * margin catalog: credit amounts stay unavailable until the owner approves a
 * conversion version.
 */
export const PROVISIONAL_CREDIT_CONVERSION: CreditConversion = {
  version: "credits/provisional-0.02",
  usdPerCredit: "0.02",
  approved: false,
  note: "Fixed CREDIT constant in worker/services/pricing.ts; not approved for catalog quotes (#361).",
};
