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
