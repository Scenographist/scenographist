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

The script reports structural validity, validator acceptance, geometry fit,
quantity expansion, source counts and local validation time separately.
`labels.json` independently records the numeric dimensions/quantities stated in
the seven briefs and only materials explicitly specified there. These authored
labels are not calculated from the response under test. Unique element names
match regardless of row order; missing/ambiguous labels fail matching, and absent
labels yield null consistency rather than a successful measurement. Names are a
controlled fixture convention, not a semantic equivalence model.

A reproduced blind spot in the old evaluator reported a 4 m object as
“dimensionally consistent” despite its brief saying 3 m, because it still fit
inside the scene. Geometry fit is now separate from agreement with brief labels.
Positive, plausible but wrong dimensions/quantities and explicit material
mismatches are detected by the offline oracle. Production materials remain free
descriptive strings; an unsupported material is not a catalogue match or an
engineering certification. Unspecified materials are not scored: five of the
seven cases have an explicit material. Missing or conflicting content is recorded
per case without aborting the rest of the report.

Provider latency and failure rate remain null and live-call count remains zero.
Seven authored fixtures passing establishes validator/layout/label behavior on
those examples; it is not a model quality or reliability benchmark. A structurally
valid positive size can still be a wrong interpretation. Designers must inspect
and confirm dimensions. Verbatim attribution proves that a phrase exists, not
that inferred geometry follows from it. Invalid types, overlong values and
unsupported object types are refused.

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


## Renewed #6 regressions and deployment readiness

The renewed audit reproduced and fixes these independent gaps while preserving
#39's prices, retry/recovery paths and provider routing:

- An overlapping draft PATCH could overwrite a newer header. The write now
  compares the original stored rows/header and returns 409 on conflict, retaining
  newer data. This protects in-flight server read/write races; it is not a new
  client revision protocol or a general multi-user merge interface.
- A failed quote read left Start enabled with an indefinite estimating label.
  Start, supplied-brief auto-start and paid retry now require a successful quote
  read; cached quotes are refreshed before auto-start, and an accessible
  unavailable state offers Retry price. Free confirmation
  and empty-scene creation do not require a model quote.
- Opening another supplied brief reused the prior flow. Each opening now owns
  its state, and obsolete responses cannot overwrite a newer recovery pointer
  or navigate/close a newer sheet. Committed server calls are not rolled back.
- Closing immediately after a cell edit cancelled the debounce and lost the
  edit. Normal sheet close now flushes the latest changes first. A refused save
  preserves the editable draft with a readable error and an explicit discard
  action; it does not pretend the save succeeded. This does not guarantee a
  pending request survives a browser/process crash.
- A failed response's breakdown ID was not retained for reopening. It is now
  stored as the current recovery pointer; reopening reads it without calling
  or charging the model again.
- Phone recovery buttons extended to x=465 on a 390 px viewport, clipping their
  action/credit label. Recovery, confirmation and footer actions now stack on
  narrow screens, retaining their existing controls and keyboard order.
- A whitespace-only “quotation” could be treated as a verified source. Such
  rows now normalize to no source and the assumed label.

The same primary model pages, official request schema, Mistral release/model
card, Apache 2.0 text and Cloudflare Workers AI terms were rechecked. The legacy
text availability/documentation conflict remains; no model was silently replaced,
repriced or tested live. Mistral's Apache licence permits commercial use subject
to its conditions; this does not establish the owner's account/provider clearance.
Vision remains unconfirmed and stored-only. Local tests inject recorded responses
and do not invoke an AI binding. An owner-authorized deployed environment is still
required for real model quality, image interpretation, context behavior, latency,
failure rate and live recovery evidence. No paid requests are authorized here.


A read-only connected-account metadata audit also found the exact configured
`@cf/meta/llama-3.1-8b-instruct` absent from model search, including deprecated
entries. The only matching result was the FP8 variant with planned deprecation
2026-11-20. The configured Mistral vision ID was listed with vision capability;
listing does not prove inference access or constitute owner permission. No
Scenographist-named Worker was found in that connected account. This audit used
only GET accounts/model-metadata/script-list endpoints and made zero model
invocations. It cannot establish availability in a different deployment account.
A replacement text model requires verified schema support, applicable product
terms, price and owner authorization before enabling or repricing it.


Renewed local validation: 636 Worker tests, 152 client tests, all three TypeScript
targets and production build pass. The six focused Worker files pass 45 cases,
and the flow file passes 10 DOM cases. Seven authored recordings match geometry,
dimensions and quantities; five cases with explicit material labels match, while
the other two are not scored for material. Provider calls remain zero and provider
latency/failure rates remain null. The affected Chromium batch passed 4 cases in
20.5 s; after the final cached-quote guard, both brief cases passed in 14.2 s at
desktop/tablet/phone sizes. The explicit phone-bounds regression failed at 465 px
before the responsive fix, then passed within the 390 px viewport. Close-save,
failed reopening, cached-quote bypass, draft-write conflict and blank attribution
regressions were reproduced before their fixes. Actual application captures were
inspected; no private artboard exports are published.

The first full PR browser run passed the brief cases but failed at the final
WebGL renderer-metadata read in the combined Draco/ETC1S lifecycle test, after its
render and three reload/disposal checks. The test now records the actual active
renderer before asset assignment, explicitly labels that observation point, and
retains every render/reload/error/disposal assertion and the existing timeouts.
All five decoder cases pass locally (30.3 s). This is a test-diagnostic ordering
repair, not a production decoder change or a physical-device performance claim.
