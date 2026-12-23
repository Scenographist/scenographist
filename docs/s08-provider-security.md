# S08 provider boundary validation

Scope: independent integration/security review for #12, #31 and #32. Reviewed merged #43/#46/#48/#50 plus subsequent #53/#67/#69/#74. S07 owns feature implementation. This change adds boundary checks to the existing implementations, not another provider or segmentation implementation. All tests use local Worker/D1/R2/DO emulation and deterministic HTTP mocks. No paid API calls, GPU inference, provisioning, deployment or model-access acceptance occurred.

## Reproduced defects and fixes

| Boundary | Evidence and resulting behavior |
| --- | --- |
| Duplicate queue messages and concurrent jobs | Concurrent non-host deliveries previously submitted twice; separate capacity SELECT/UPDATE exceeded four running jobs. A single conditional D1 update claims a job and enforces user capacity before provider submission. |
| Changed clearance/quote after enqueue | Dispatch and potentially paid polling recheck provider clearance and the recorded quote. Missing, nonfinite or nonpositive price data fails closed. No production prices or licence-register entries changed. |
| Ambiguous paid POST | Network failure, 5xx or malformed success can follow acceptance. These are terminal unknown outcomes, requiring inspection before manual retry. An explicit 429 permits bounded queue retry. Provider HTTP fetch and JSON-body reads share a 20-second budget, a 1-MiB body limit, strict UTF-8 and no redirects or raw provider-body logging. |
| Processing interruption | Every provider has a submission watchdog. A persisted in-flight poll flag prevents replay of an interrupted poll that might have created a paid refinement/segmentation stage. Tests inject persisted state; they do not claim an actual process-kill or live-provider exactly-once experiment. |
| Deleted/stale source | Missing owned scene/job stops dispatch/polling. Segmentation checks its original asset before the next provider call. World requests carry an optional UUID generation tag; replacement and scan imports invalidate previous results/failures. Legacy untagged worlds retain a latest-job fallback. |
| Concurrent manual retry | Nullable migration 0012 plus a unique retry_of index creates one continuation for concurrent retry calls. Historical jobs remain intact. |
| Cancellation races | Conditional terminal writes preserve Cancelled if copying fails late. Coordinator handoff rechecks D1 and attempts remote cancellation when cancellation wins after recording the remote task id. Prepared state can recover that known id for cancellation. Remote cancellation is best effort and only available for adapters implementing it. |
| Host input grants | Existing HMAC, purpose, user/job, expiry and active-job gates retained. GET is additionally bound to the recorded reference image; deleting the source scene revokes both capabilities. Missing signing secret fails configuration/signing/verification safely. |
| Host uploads | Decimal positive Content-Length, 100-MiB maximum, safe GLB/PLY filename, MIME allowlist, SHA-256, fixed-length streaming, conditional creation and owned-partial cleanup. Omitted MIME remains allowed for the existing Python worker. Interrupted upload can be retried; a completed upload cannot be overwritten. |
| Provider downloads | HTTPS without credentials, literal IPs or local suffixes; at most three independently checked redirects. No authentication forwarded. Known-size files stream through a fixed-length pipe; unsized files have a smaller memory bound. Conditional create and copy identity limit cleanup to the attempted write. |
| Malformed assets | GLB full-container lengths/chunks/truncation, duplicate chunks and embedded-only resources; PLY vertex payload/ASCII columns and finite decimal values. Original main accepted the external-resource GLB and empty binary PLY reproductions. Complete legacy SPZ v1–3 stream length, gzip integrity, point count and decoded-size checks now precede World publication. Point counts come from stored bytes, not provider tier claims. |

## Replay, ownership and provenance

Host URLs are bearer capabilities. GET replay (and safe HEAD metadata) remains permitted while the job is active and token valid. Wrong GET/PUT purpose is 403; unimplemented POST/PATCH/DELETE methods are 404. PUT replay is 409 with the stored checksum to support the existing host's safe resume behavior. Cross-user, cross-job, forged, altered and expired grants are rejected. Asset output keys supplied by a host must carry the matching host/user/job upload metadata. Scene mutations still go through existing validated SceneGraph operations and ownership checks. Generated models remain visual-only; existing provenance, hierarchy and material protections are retained.

## Resource limits

- Provider JSON: 1 MiB and 20 seconds including body consumption.
- Provider file: 100 MiB with known length; 8 MiB without length; 60-second transfer deadline, 120-second completion download budget.
- Job outputs: 32 files, 256 MiB total; inline JSON 1 MiB; thumbnail 8 MiB within the remaining job budget.
- Host GLB JSON: bounded header scan (1 MiB + container overhead); PLY header/line: 64 KiB.
- SPZ decoded legacy payload: 256 MiB; v4/extension frames remain unsupported.

GLB/PLY transport checks are not full Khronos/geometry conformance or semantic reconstruction validation. Existing Studio/segmentation validators remain responsible for their deeper contracts. Other splat formats retain the existing stored-header checks; this review does not claim full decoding of every format. URL validation does not perform DNS pinning and is not a complete DNS-rebinding defence or a provider-CDN allowlist. Failed jobs may retain validated owned files for inspection; no claim of universal orphan cleanup is made.

## Reproduction

```sh
npm run check
npm run test:worker
npm run test:client
npm run test:worker -- worker/test/provider-resilience.test.ts worker/test/provider-http.test.ts worker/test/provider-assets.test.ts worker/test/sam3d.test.ts worker/test/worlds.test.ts worker/test/parts-split.test.ts
npm run test:e2e
```

The transport suite intentionally interrupts fixed-length streams; workerd can print client-disconnect diagnostics while the assertions verify rejection and absence of a retained partial object. These are not hidden test failures.

Acceptance evidence is recorded in the PR and linked issues at the exact tested commit. No live provider output/quality, physical-phone GPU memory, authorized SAM3D Linux/CUDA build or production credentials are established here. Existing owner-approved pricing/licence and provider-retirement decisions remain applicable. Independent queue-enqueue recovery is tracked separately before this task is considered delivered.

## Primary implementation references

- [Cloudflare Queues delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/): at-least-once delivery requires consumer idempotency.
- [Durable Object alarms](https://developers.cloudflare.com/durable-objects/api/alarms/): alarm retries and at-least-once execution.
- [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/): fixed-length streams and conditional writes.
- [Niantic SPZ legacy reader](https://github.com/nianticlabs/spz/blob/main/src/cc/load-spz.cc): version-specific packed payload layout. Synthetic fixtures authored in this repository are not original provider exports.

Local final core run: all three TypeScript targets passed; 657 Worker tests in 51 files passed; 146 client tests in 24 files passed; 3 security smoke checks passed. Full Chromium run: 31 passed, 2 existing optional external-asset cases skipped (2.0 minutes). The new provider tests use mocks and do not turn those skipped external-asset cases into live provider evidence.

## Durable enqueue recovery follow-up

Registration with the existing per-job Durable Object now precedes D1 insertion. The object stores only job/user identity and counters; even large source requests remain in D1. An alarm re-enqueues an owned `queued` row from its persisted request and arms its next attempt before sending. Losing the immediate Queue acknowledgement returns the same durable job identity instead of marking it failed and encouraging another submission. Duplicate queue messages still pass through the atomic dispatch claim; the alarm itself makes no provider calls. Terminal rows and unknown running submissions are never resubmitted.

Recovery runs at one-minute intervals with at most 240 queued-row attempts, after which the job fails visibly. A registration whose row never appears is removed after five missing-row alarms. These are bounded recovery windows, not an atomic transaction spanning D1/Queues/DO or an unlimited outage guarantee. Historical rows created before this path do not acquire an enqueue registration retroactively. Native alarm retries also apply to transient storage/D1 failures. This reuses the existing coordinator/bindings and introduces no infrastructure resources or deployment.

Dispatch now claims before reading images/models, repeats source validation after buffering, and rechecks cancellation before the provider call. Input preparation failure releases only its still-active claim; no paid call has happened, so retry is safe. Barrier-based tests reproduced duplicate reference reads before this change. Additional tests cover an abandoned delivery, failed queue acknowledgement, seven consecutive Queue send errors, bounded exhaustion, missing insertion, deleted/cancelled rows, unknown paid outcomes, local input errors and cancellation during buffering. Persistent-state injection models interruption; no actual provider task/process kill was performed.

Follow-up local checks: 666 Worker tests / 52 files, 146 client tests / 24 files, 3 security smoke checks and all three TypeScript targets passed. The first full browser attempt had 30 passes, 1 command-palette Escape dismissal timeout and 2 skips. An unchanged repeat passed dismissal, then six later cases received real 429 registration refusals. A grouped-owner attempt then passed 30 cases but exhausted the 100-request default budget in film. Measurement cases now retain separate owners, and the existing fixture helper paces new registrations seven seconds apart. All production auth/default limits and assertions remain unchanged. Final browser and CI results are recorded at the PR head; earlier failures are retained as evidence rather than reported as successful runs.

Distinct user create requests remain separate runs. Replay protection here covers queue deliveries for the same job, the existing active segmentation slot and concurrent retry continuations. This does not establish a stable client-supplied HTTP idempotency-key contract for arbitrary create requests or automatically collapse intentionally separate generations.

Final paced follow-up Chromium run: 31 passed, 2 existing optional external-asset skips, 2.7 minutes. All five measurement disciplines and all four World browser cases passed with normal rate limits. No production UI component or timeout/assertion was changed.

## Concurrent World request correlation

A current tagged request must be allowed to publish even when an older request inserts its D1 row later. Result application now reads the source job's own tag and compares it with the current scene tag. Database insertion order is used only for historical untagged requests; those cannot replace a tagged node. A tag supplied with a creation-failure patch is a precondition, preventing an older failed creation from reverting the new request. SceneGraph revision checks repeat these guards after a concurrent scene edit.

Two deterministic regressions failed before the fix: reordered D1 insertion suppressed the current valid result, and an older failure patch reverted the newer tag/state. Both pass afterward; a third test preserves the historical latest-job fallback. The reordered-insertion fixture models the separate scene/D1 commit order and uses mocked provider output, not a live concurrent-provider experiment.

World correlation follow-up local validation: all three TypeScript targets passed; full Worker suite 669 passed / 52 files; all four affected World Chromium workflows passed (35.1 seconds). Base recovery branch's full Chromium run remains 31 passed / 2 optional skips. Native invalid-stream diagnostics remain as documented above.
