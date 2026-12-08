# Brief evaluation (#6)

PR #39 already supplies prices, retries, recovery and reference-image routing.
This follow-up exercises those paths rather than introducing another runner.

Run the offline dataset with `node --import tsx script/evaluate-breakdown.ts`.
Run its API and adversarial regressions with
`npm run test:worker -- worker/test/breakdown-evaluation.test.ts worker/test/breakdown-runs.test.ts worker/test/breakdown-references.test.ts worker/test/breakdown-model.test.ts`.
The normal test suite includes them. Browser checks use
`npm run test:e2e -- tests/e2e/brief-evaluation.spec.ts`.

`evals/breakdown/cases.json` contains seven **authored deterministic recordings**,
not transcripts of actual provider requests: theatre/stage, film/VP, architecture,
interior, game, exhibition/event and experiential installation. The last two run
through Stage; no new discipline schema is implied before #47. Each case records
its brief, fixed bounds, source phrases, dimensions, quantities and expected count.

The script reports structural validity, geometric violations, quantity expansion,
verified source count and local validation time. Provider latency and failure
rate are null and live-call count is zero. Seven fixtures passing means this
validator/layout works on the fixtures; it is not a model quality or reliability
benchmark. A valid positive size can still be an incorrect interpretation of a
brief. The designer must inspect and confirm dimensions; verbatim source
attribution proves a phrase exists, not that inferred geometry follows from it.
Materials remain descriptive strings, not catalogue or engineering certifications.
Invalid types, overlong values and unsupported object types are refused.

Regression coverage includes malformed/truncated JSON, extra model coordinates,
negative/nonfinite/oversized dimensions, conflicting fixed bounds, oversized
material data, whitespace-only names, excessive quantities/palettes, invented
quotations, maximum 20,000-character scripts, no objects before confirmation,
deterministic placement and repeat confirmation. Failed geometry writes no scene.
A deferred recording proves a stale success **and failure** cannot overwrite a
recovered retry. Recovery does not make another paid call automatically.

References must be owned uploaded PNG/JPEG/WebP files: at most six, 5 MiB each,
15 MiB total, non-empty, unique keys and matching file signatures. Checks occur
before creating a run and again before execution. Signature checks do not fully
decode a codec. Unsupported GIFs and over-limit files are refused with a reason;
they are no longer silently dropped while a different model or price is used.
The generic assets endpoint retains its broader 25 MiB limit for other uses.

## Primary-source deployment audit, 2026-12-08

- [Cloudflare JSON mode](https://developers.cloudflare.com/workers-ai/features/json-mode/)
  still lists the configured `@cf/meta/llama-3.1-8b-instruct` with
  `response_format:{type:"json_schema",json_schema:...}`. However its
  [model page](https://developers.cloudflare.com/workers-ai/models/llama-3.1-8b-instruct/)
  redirects to unavailable. The [FP8 variant](https://developers.cloudflare.com/workers-ai/models/llama-3.1-8b-instruct-fp8/)
  says deprecated November20,2026. This conflicting documentation is a real
  deployment blocker: verify account model availability and schema support
  before selecting a replacement and rechecking its price/terms. We do not
  silently switch to a larger, differently priced model.
- [Mistral's release](https://mistral.ai/news/mistral-small-3-1/) and
  [official model card](https://huggingface.co/mistralai/Mistral-Small-3.1-24B-Instruct-2503)
  identify Apache2.0 and commercial use. [Apache2.0](https://www.apache.org/licenses/LICENSE-2.0)
  allows use/distribution subject to licence, attribution and change notices;
  it grants no trademark rights or warranty.
- [Cloudflare's model page](https://developers.cloudflare.com/workers-ai/models/mistral-small-3.1-24b-instruct/)
  identifies the existing vision model, 128,000-token context and published
  per-million-token rates. Its [official schema source](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/workers-ai-models/mistral-small-3.1-24b-instruct.json)
  documents `guided_json` and inline `image_url` data URIs; remote image URLs
  are not accepted. Request-shape tests use a fake binding, never Cloudflare.
- [Workers AI service terms](https://www.cloudflare.com/service-specific-terms-developer-platform/)
  retain customer rights in inputs/outputs, leave model terms and end-user
  support/content rights with the customer, and distinguish third-party
  AI Gateway services. Reading them here does not accept terms for the owner.

The model licence is now verified at primary sources. The existing vision
register remains unconfirmed; this task makes no owner/account permission or
live-deployment claim. Existing product quote rows stay unchanged and are not
claims of measured provider cost. No paid request or infrastructure provisioning
was performed. An authorized preview is still needed for actual output quality,
latency/failure rates, context truncation, reference-image interpretation and
confirmation recovery with a live binding. Retain those acceptance criteria.
