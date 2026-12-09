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

## Separate readiness gates, 2026-12-09 (#6 / #134)

These gates are independent. Passing an offline fixture or reading a known quote
does not satisfy any deployment or live-provider gate.

| Gate | Evidence | Remaining requirement |
| --- | --- | --- |
| Model and permissions | Read-only account model search, including deprecated models, again omitted the exact configured `@cf/meta/llama-3.1-8b-instruct`. Its only matching result was `@cf/meta/llama-3.1-8b-instruct-fp8`, with planned deprecation `2026-11-20`. Mistral's configured vision model was listed. The official schema and model-card sources linked above still document vision input and Apache 2.0 respectively. | Owner selects and authorizes an available text model after verifying its schema, terms and price. Vision remains unconfirmed in the provider register; a listing or open licence is not account permission. No model was replaced or enabled. |
| Binding and environment | Root `wrangler.toml` declares AI; its named preview and production profiles omit it. `localConfiguration()` explicitly removes AI. The fresh script-list read found a Scenographist-named script in the connected account, superseding the earlier absence observation above. Its deployed bindings, origin and account were **not** verified as the intended preview environment. | Owner-configured target environment with the correct binding and access. Neither a script name nor a local fake binding proves this gate. |
| Quote | `breakdownPrice()` and the API/DOM regressions exercise the existing internal 1-credit text quote and conditional 2-credit vision quote. References remain stored-only while vision is unconfirmed. Unavailable quote reads disable paid actions and offer retry. | Any replacement model needs a separately verified product/provider quote. Existing product-credit rows are not measured token costs, permission or availability. No price changed. |
| Live validation | CI uses authored recordings or fake bindings. The Worker test setup rejects accidental live AI calls. The seven-discipline offline evaluation reports zero live calls and null provider latency/failure rate. | Owner-authorized preview inference for actual dimensional interpretation, reference understanding, long-context quality, latency, failures and recovery. No paid request or owner-controlled test environment was used for this validation. |

The partial-upload regression first failed with `Reference images · 0/6` after
the first upload succeeded and the second was interrupted. The form now keeps
each acknowledged asset key immediately and rejects malformed receipts. Retrying
only the missing image preserves both keys without uploading the first again.
The Chromium regression uses real local R2 upload/readback for these receipts,
interrupts the second request **before** the Worker receives it, and submits the
resulting keys to an explicitly recorded model response. This establishes
in-form recovery; it does not establish browser-crash draft recovery, multipart
resumption, or idempotency after a lost acknowledgement. Generic `/api/assets`
uploads still allocate new keys per successful POST.

#134 remains dependent on the saved experience contract (#133 / PR #185), the
approved First Project artboards (#149), and the project upload path (#152 /
PRs #173 and #191). At this audit they are not all available on main; #149's
latest handoff says the artboards have not been produced. No private designs
are published. The optional fields and server-side pre-run draft integration
are not implemented or claimed by this fix. In particular, #152's project-file
receipt `{projectId,id,url}` cannot be passed as a breakdown R2 key: a future
integration must resolve it server-side after ownership verification or retain
the generic reference contract, including its six-file, type/signature and
5 MiB/file, 15 MiB/total limits. Existing submitted breakdown persistence,
retry/confirmation and server draft autosave from merged PRs #25, #39, #65, #86
and #106 are reused. The all-empty optional-fields compatibility and interrupted
two-reference **server draft** acceptance checks remain open for #134.

## Offline compatibility recordings, 2026-12-09 (#6)

`evals/breakdown/compatibility.json` holds 39 synthetic **authored** recordings (29 from #231, 10 added for explicit units),
none of them provider output. Each carries its own labels and the verdict the
evaluator must reach. `script/evaluate-breakdown.ts` reports them under
`compatibility` and exits non-zero on any mismatch. The seven-case summary
above is unchanged.

| Group | Cases | What they pin |
| --- | --- | --- |
| Units (19) | centimetre, millimetre, feet and feet-and-inches briefs, wrong conversions and ambiguous prose | A unit error that exceeds a fixed venue is refused. A size that contradicts a dimension the brief states with an explicit unit is refused by the local check below, even when it fits. Prose that cannot establish a unit or an axis is accepted and detected only by authored labels. Canonical metres are stored as returned. |
| Venue (8) | absent, flagged missing, no place or objects, conflicting, partial, zero, negative or string dimensions | With no venue, bounds are derived from the rows. Rows returned alongside `missing` give 422 `Brief is missing: …`, and nothing is drafted. An object wider than the fixed venue is refused, not shrunk. Malformed venue input gives 400 before any row is written or any model call is made. |
| Output (12) | empty, whitespace, truncated mid-string or after a row, Markdown fence, trailing prose, concatenated, double-encoded, top-level array, provider envelope, null, missing `rows` | Each one gives 502 with the row stored `failed`, `rows='[]'`, an error message and no scene. Fences and prose are not stripped. |

`worker/test/breakdown-compatibility.test.ts` replays every recording through
`POST /api/breakdowns`. Strings go through the production
`decodeBreakdownResponse`, and model calls are counted.

**Retry without spend.** A failed run is never re-run or charged by itself.
- A too-short brief fails before the model call, and retrying it still makes no call.
- An interrupted provider (`AbortError`) gives 503, then truncated output gives 502, then a retry with a valid recording drafts. That is three calls, one per explicit retry, and `quoted_credits` stays at one run's quote (1).
- Of two simultaneous retries, exactly one reaches the model; the other gets 409.
- A stalled `working` run is recovered to `failed` on read without a model call.

A mutation check confirmed these tests catch a disabled fixed-bounds check and a
fence-stripping decoder.

**Reproduce (no network, no AI binding):**
```bash
node --import tsx script/evaluate-breakdown.ts
npx vitest run worker/test/breakdown-compatibility.test.ts worker/test/breakdown-oracle.test.ts worker/test/breakdown-evaluation.test.ts
```

**Still an owner decision, not changed here:**
- the replacement text model;
- the deployed AI binding and target environment;
- vision-register confirmation, provider activation and any quote change.

`BREAKDOWN_MODEL`, the prices and the provider register are untouched. Authored
recordings show how the validator and routes behave. They say nothing about how
often a real model makes unit errors, or how it reads venues.

## Explicit-unit contradictions vs ambiguous prose, 2026-12-09 (#6)

#231 recorded wrong-unit sizes that fit the venue but were still drafted.
Merged main `3cf7d6d` reproduces six such cases with explicit units in the brief.
The route returned 201 for each:
- centimetres read as metres;
- one axis off by ten;
- centimetres converted twice;
- millimetres divided by 10 000;
- feet read as metres;
- "4 ft 6 in" returned as 4.5 m.

`shared/breakdown-units.ts` now checks these deterministically, where model
output is normalized (`runBreakdown`) and in the offline evaluator. It makes no
provider call and reuses `parseLength`. It never runs on a designer's PATCH, so
a deliberate change away from the brief is kept.

**Checked.** The check reads the sentence that holds the row's verified source
phrase, after that phrase, and needs exactly one `<number><unit> wide|deep|high|tall`
statement per axis, with each number carrying m, cm, mm, ft or in.
- If a size differs by more than 0.5 mm (or 1 ppm), the run fails with 502 and
  the error names the row, the axis, the stated text and any recognised factor.
- Those factors are: ×100, ×1000, ×10, feet or inches read as metres, and
  double conversion.

**Not checked**, because the text cannot establish the unit or the axis:
- bare numbers, or one unit for the whole sentence;
- approximations, ranges and limits;
- "long", or "3 by 2 m";
- two statements for one axis, which includes a brief that contradicts itself;
- statements before the phrase or in another sentence;
- assumed rows, whose source is not verified.

Seven `ambiguous-*` recordings pin this: such rows are drafted unchanged. For
these, the real criterion (dimensions that match the designer's intent) is met
only by designer review. The authored labels show the gap offline; they are not
a production check.

**Unchanged:**
- The seven normal recordings and the existing brief flows.
- `BREAKDOWN_MODEL`, prices and the register.
- Retry cost. A refused run is `failed` like any other invalid output, and an
  explicit retry is one normal run at the same quote. A model that repeats the
  same contradiction fails again, and nothing retries by itself.

No code-level unit loss or double conversion was found:
- fixed dimensions and table cells are entered through `LengthInput`/`parseLength`
  and stored as canonical metres;
- display conversion never writes back.

Tests: `worker/test/breakdown-units.test.ts`, `breakdown-compatibility.test.ts`
and `breakdown-oracle.test.ts`. With only the `runBreakdown` check removed, 7
route tests fail (201 instead of 502); with it, they pass.
