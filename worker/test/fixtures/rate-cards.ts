/**
 * Test-only rate cards (#361). kind "fixture": lookupRate refuses them unless
 * a caller passes allowFixtures, so they can never price a live quote.
 */
import type { CreditConversion, RateCard } from "../../../shared/pricing/rate-catalog";

/** A unit cost of exactly $0.75, to prove $1.00 retail and $0.25 gross profit. */
export const FIXTURE_FLAT_CARD: RateCard = {
  version: "fixture/flat-0.75",
  kind: "fixture",
  effectiveFrom: "2026-01-01T00:00:00Z",
  currency: "USD",
  source: { url: "fixture", docsSource: "fixture", retrievedAt: "2026-01-01", sha256: "fixture" },
  freeNeuronsPerDay: 0,
  entries: [{ model: "@fixture/flat", hosting: "cloudflare-workers-ai", unit: "step", per: 1, currency: "USD", cost: "0.75" }],
};

/** A later fixture price for the same Mistral model, to test rollover and stale quotes. */
export const FIXTURE_MISTRAL_LATER: RateCard = {
  version: "fixture/mistral-later",
  kind: "fixture",
  effectiveFrom: "2027-01-01T00:00:00Z",
  currency: "USD",
  source: { url: "fixture", docsSource: "fixture", retrievedAt: "2027-01-01", sha256: "fixture" },
  freeNeuronsPerDay: 10000,
  entries: [
    { model: "@cf/mistralai/mistral-small-3.1-24b-instruct", hosting: "cloudflare-workers-ai", unit: "input-token", per: 1_000_000, currency: "USD", cost: "0.4" },
    { model: "@cf/mistralai/mistral-small-3.1-24b-instruct", hosting: "cloudflare-workers-ai", unit: "output-token", per: 1_000_000, currency: "USD", cost: "0.6" },
  ],
};

/** An approved conversion for tests only; the real conversion is not approved. */
export const FIXTURE_APPROVED_CONVERSION: CreditConversion = {
  version: "fixture/credits-0.001",
  usdPerCredit: "0.001",
  approved: true,
  note: "Test only.",
};
