# Cloudflare model rate catalog (#361, P1)

Session 12 owns the rate versions and the invoice arithmetic. Session 06 owns
the ledger, reservations and balances (#360). Session 11 owns model selection.
This document describes the catalog library in `shared/pricing/`. Nothing in
it is wired into live charging yet.

## Rule

Retail for a published Cloudflare unit cost C is **P = C ÷ 0.75**, which gives
a 25% model gross margin. Arithmetic is exact: rationals of BigInts, parsed
from decimal strings. The only rounding is invoice-level, applied once (the
batch total rounded up to the cent, or whole credits rounded up).

| Check | Cost | Retail |
| --- | --- | --- |
| Normalized | $0.75 | $1.00 (gross profit $0.25) |
| Mistral Small 3.1, input | $0.351 / M tokens | $0.468 / M |
| Mistral Small 3.1, output | $0.555 / M tokens | $0.740 / M |
| 1,000 input + 500 output | $0.0006285 | $0.000838 (invoice $0.01) |

## Verified card `cf-workers-ai/2026-12-11.1`

- **Source:** <https://developers.cloudflare.com/workers-ai/platform/pricing/>, read on 2026-12-11.
- **Digest:** SHA-256 `a7163306…731e1` of the docs source file `cloudflare-docs/src/content/docs/workers-ai/platform/pricing.mdx` that renders that page.
- **Coverage:** only the models the worker calls today.

| Model | Used by | Units (cost) |
| --- | --- | --- |
| `@cf/meta/llama-3.1-8b-instruct` | breakdown text, scene commands, generation text | input $0.282 / M, output $0.827 / M |
| `@cf/mistralai/mistral-small-3.1-24b-instruct` | breakdown with reference images | input $0.351 / M, output $0.555 / M |
| `@cf/black-forest-labs/flux-1-schnell` | generated images | $0.0000528 per 512×512 tile, $0.0001056 per step |

The card also records Cloudflare's neuron equivalents (telemetry only) and the
daily free allocation of 10,000 neurons. The free allocation reduces provider
cost and is never a retail line.

**Kept out:**
- **Test fixtures** have `kind: "fixture"` and live in `worker/test/fixtures/rate-cards.ts`. Live lookups refuse them.
- **Owned-GPU tariffs** (`shared/pricing/tariff.ts`, empty), **subscriptions and signup allowances** are separate decisions. A card only accepts `hosting: "cloudflare-workers-ai"`.
- **Currencies other than USD** are refused, not defaulted.

**Credit conversion:** today's fixed `CREDIT.usd = 0.02` in `worker/services/pricing.ts` is recorded as `credits/provisional-0.02` with `approved: false`. Quotes therefore show credits as unavailable until the owner approves a conversion version.

## Library

**`exact.ts`:**
- Exact parse, add, multiply, divide and round.
- `toExactString` gives a decimal, or `n/d` when the value repeats. Retail is C × 4⁄3, so for example $0.4 becomes `8/15`.

**`rate-catalog.ts`:**
- Immutable, validated cards. Duplicate model and unit entries, duplicate versions, bad intervals, non-positive costs, other hosting and other currencies are all rejected.
- `lookupRate` is the single lookup. Unknown version, model or unit is *unavailable*, never free.

**`quote.ts`:**
- The public quote carries the rate version, an estimate flag, exact line retail, the exact total, the invoice total and the credit view.
- Provider cost and gross profit live only in the separate `wholesale` record.
- `canSubmit` refuses unavailable prices, unapproved credits and insufficient balance. Free work, with no priced lines, is always allowed.

**`settlement.ts`** (a contract for S06; it touches no balance):
- `authorize` binds the accounting-event ID, logical job ID, rate version, models and cap. An estimate needs an explicit cap.
  - `settle` prices at the authorized version, refuses model substitution and duplicate attempt or meter records, and charges at most the cap. Failed attempts and anything above the cap are absorbed by the operator. An omitted quoted meter on the accepted attempt or an empty report leaves the authorization held and the receipt unresolved. Explicitly metered zero and a recorded cancellation can release the cap. Neurons reported alongside tokens are telemetry, not a second charge.
- `SettlementBook` keeps one receipt per logical job and accounting event. Metered evidence can finalize a pending receipt under the original rate, quote scope and cap. Replays of a final receipt return the original. Each refund ID applies once, up to the existing charge.

**`reconcile.ts`:** reports list retail, discounts, refunds, net retail, absorbed retail, provider list cost, the free-allocation credit, and expected versus realized gross profit, each as a separate figure. The report does not depend on order.

## Hard-coded prices today, and their consumers

`worker/services/pricing.ts`:
- `priceTable` rows (flat credits) and `CREDIT.usd = 0.02`.
- Consumers: `worker/services/breakdown.ts` (`breakdownPrice` computes `credits × 0.02` in floating point, and the charge), `services/jobs.ts`, `services/dress.ts`, `services/capabilities.ts`, `durable/GenerationJob.ts`, `routes/imageLayout.ts`, `routes/parts.ts`, `routes/worlds.ts`, `routes/dress.ts` and `worker/index.ts`.
- `worker/services/generation.ts` calls Llama and FLUX without a price row.

## Integration gaps (cross-owner)

1. **#360 (S06), the ledger.**
   - Adopt or adapt `Authorization` and `Receipt`.
   - The fields #360 names are present: versioned quote or cap, accounting-event ID, logical job ID, settle or release, immutable receipt.
   - Still S06's to decide: reservation storage, workspace balance, concurrency and release on cancel.
2. **#360 and #132, `pricing.ts`.** Under #360's plan S06 also edits `worker/services/pricing.ts`. Replacing the flat Workers AI rows and the `CREDIT` constant with catalog quotes therefore needs S06 to agree the change first.
3. **Model selection (S11).** No user-facing Workers AI model picker exists, because the models are fixed constants. `pricedModels(card)` is the list a picker should offer, and models absent from it should show as unavailable.
4. **Credit conversion.** This needs the owner's approval of a conversion version before any credit amount derived from the catalog is shown.
5. **Landing and Settings copy (#361 checklist).** This waits for 2 and 4. `tests/e2e/landing-price-units.spec.ts` should be extended once a quote is served.

## Infrastructure cost record (#361 scope of 12 December, #415)

`shared/pricing/infrastructure-cost.ts` attributes what first-party compute cost. It never prices anything for a user: the 25% hosted-model margin above does not set a GPU tariff, and the cost record has no retail field.

- Each line names environment, workload, node, attempt, component (boot, warm compute, idle, retry, failed attempt, storage, transfer, teardown), currency, time window and rate provenance (`fixture`, `dated-offer` or `dated-bill`).
- An unknown amount is `null`, counted in `unknownLines`, and makes the unit cost `incomplete`. It is never treated as zero.
- The unit cost divides the known total, failed attempts included, by accepted deliverables. With none accepted it is `undefined-zero-accepted`.
- `billStatus` stays `pending-bill` until every line comes from a dated bill.
- `pilotGate` admits a pilot only when compute, storage and transfer are all bounded, an owner approval is recorded (tooling never fills it), the approval's fingerprint matches the offer's material terms, and the cap covers the estimate. It reports the first unmet step in a fixed order. A changed region, hardware, driver, price, duration, image or input set voids a prior cap.
- `acceleratedEvidence` refuses CPU evidence (including a CPU recipe on a GPU host, or a software fallback) for an accelerated target.
- `shareableSummary` keeps totals only, and `privateFields` lists account or credential-like keys in anything about to be shared.

Reservations, balances and customer settlement stay with #360. All test amounts and offers are synthetic.
