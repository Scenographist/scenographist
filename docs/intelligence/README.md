# Local AI Engineering Intelligence

Evidence about the repository, produced by scripts in the repository. This is
the index for the SCENO-INT issues and the conventions they share.

It adds evidence. It does not replace production CI: `scripts/ci/gate.mjs`, the
gate table, the job names and the existing tests are unchanged.

## Index

| Issue | What | Code | Schema | Document |
|---|---|---|---|---|
| #581 SCENO-INT-01 | Inventory of checks, gate table, test coverage, migrations and claims at one revision | `scripts/intelligence/check-inventory.mjs` | `schemas/intelligence/check-inventory.schema.json` | [check-inventory.md](check-inventory.md) |
| #582 SCENO-INT-02 | Threat model, authority matrix of the producer, collector, reviewer, local agent and owner, and signed ingestion requests | `scripts/intelligence/authority.mjs` | `schemas/intelligence/authority-matrix.schema.json`, `authority-request.schema.json`, `ingestion-public-keys.schema.json` | [threat-model.md](threat-model.md), [authority.md](authority.md) |
| #583 SCENO-INT-03 | Closed schemas of the eight record kinds (test-events, browser-receipt, manifest, domain-receipt, repair, admission, generation, kill-switch) with semantic checks and golden and malformed fixtures | `scripts/intelligence/schemas.mjs` | `schemas/intelligence/<kind>.v1.schema.json` | [schemas.md](schemas.md) |
| #584 SCENO-INT-04 | Structured test events from Vitest JSON reports: stable assertion ids, setup failures kept apart from assertion failures, counts reconciled against the runner's totals | `scripts/intelligence/test-events.mjs` | `schemas/intelligence/test-events.v1.schema.json` | [test-events.md](test-events.md) |
| #585 SCENO-INT-05 | Browser receipts per Playwright shard slot, and a cross-slot verify against the plan and the workflow matrix | `scripts/intelligence/browser-receipt.mjs` | `schemas/intelligence/browser-receipt.v1.schema.json` | [browser-receipts.md](browser-receipts.md) |
| #586 SCENO-INT-06 | Artifact manifest bound to repository, commit, workflow, run, attempt, job and artifact name; verified only against a digest from trusted metadata | `scripts/intelligence/manifest.mjs` | `schemas/intelligence/manifest.v1.schema.json` | [manifest.md](manifest.md) |
| #613 SCENO-INT-33 | The owner's L0–L5 thresholds, one row per requirement, and a check of which are met by accepted receipts from real work; none is | `scripts/intelligence/qualification-levels.mjs`, `docs/intelligence/qualification-levels.json` | closed check in the module | [qualification-levels.md](qualification-levels.md), [programme-register.md](programme-register.md), [report of 25 December 2026](qualification-report-2026-12-25.md) |
| #613 SCENO-INT-33 | One private record for each research resource: provenance, claimed and verified licence, duplicates, and each use allowed or denied with its reasons; a list of missing archives; made-up data only | `scripts/intelligence/resource-register.mjs`, `scripts/intelligence/research-catalogue.py` | closed checks in the module | [resource-register.md](resource-register.md) |
| #631 SCENO-INT-EPIC-11 | Sets of real tasks for L2 and L3: fixed and approved before the first run, digests only, every task counted, roles kept apart; no set exists yet | `scripts/intelligence/task-set.mjs` | closed check in the module | [real-task-sets.md](real-task-sets.md) |
| #631, #614 | 56 public questions in seven kinds of work, and a seal for a hidden set that someone else writes; no hidden set exists and no model has answered | `scripts/intelligence/domain-cases.mjs`, `scripts/intelligence/case-seal.mjs` | closed checks in the module | [sealed-cases.md](sealed-cases.md) |
| #588 SCENO-INT-08 | Advisory CI sidecars: test events in `validate`, a browser receipt per `studio-e2e-shard` slot, a manifest and its digest in the job summary, separate `intelligence-*` artifacts; never changes a job result | `scripts/intelligence/sidecar.mjs` | (the three above) | [ci-sidecars.md](ci-sidecars.md) |
| #589 SCENO-INT-09 | CAD verification receipts: STEP and native-assembly readbacks as domain receipts (units, topology, volume, dimensions, tolerance, reader revision) | `scripts/intelligence/cad-receipts.mjs` | `schemas/intelligence/domain-receipt.v1.schema.json` | [cad-receipts.md](cad-receipts.md) |
| #590 SCENO-INT-10 | Export conformance receipts, glTF binary first: Khronos validator report and an independent container and geometry recount, bound to each file's digest | `scripts/intelligence/export-receipts.mjs` | `schemas/intelligence/domain-receipt.v1.schema.json` | [export-receipts.md](export-receipts.md) |
| #591 SCENO-INT-11 | Spatial receipts for experience routes: route order, waypoints, distance, clearance, corridor width and below-target flag against the #496 checker's recomputation (not a safety assessment) | `scripts/intelligence/spatial-receipts.mjs` | `schemas/intelligence/domain-receipt.v1.schema.json` | [spatial-receipts.md](spatial-receipts.md) |
| #592, #593, #594, #619, #620 | Audio, MVR, GPU, render and simulation payloads written as shared domain-receipt records, bound to the payload by digest | `scripts/intelligence/domain-envelopes.mjs` | `schemas/intelligence/domain-receipt.v1.schema.json` | [domain-envelopes.md](domain-envelopes.md) |
| #603 SCENO-INT-23 | Share of the declarations at one commit that the repository graph lists, counted by other parsers (Babel, Python bytecode, SQLite), and a symbol lookup that refuses a stale graph | `scripts/intelligence/symbol-coverage.ts` | none | [symbol-coverage.md](symbol-coverage.md) |
| #617 SCENO-INT-37 | From a measured gap to an admitted finding: why tasks fail, bounded research assignments, a hidden-answer check, independent verification and admission, and progress measured without exposed tasks; made-up data only | `scripts/intelligence/research-loop.mjs` | closed checks in the module | [research-loop.md](research-loop.md) |
| #611 SCENO-INT-31, #630 | What a whole team may do: the owner's team size and budget, recommendations that disagree, and verification besides review; made-up data only | `scripts/intelligence/team-gate.mjs` | closed checks in the module | [team-gate.md](team-gate.md) |
| #618 SCENO-INT-38 | Geometry oracles: exact predicates, intersections, transforms, mesh manifoldness, volume and B-rep counts with analytical expected values and error bounds (a library for receipt builders and tests; no receipts of its own) | `scripts/intelligence/geometry-oracles.mjs` | none | [geometry-oracles.md](geometry-oracles.md) |
| #598 SCENO-INT-18 | Private resource plan and cost review: separate Worker, D1 (plus a separate read-only-bound database for the owner-only public key registry), R2, queue and DLQ (14-day retention, metrics-only Worker, daily status), owner alert, Access, secret names, cron, budget, kill switch and owner approvals; non-deployable example config `deployment/intelligence/wrangler.intelligence.example.toml` | `scripts/intelligence/resource-plan.mjs` | `schemas/intelligence/resource-plan.schema.json` | [resource-plan.md](resource-plan.md) |
| #599 SCENO-INT-19 | Authenticated ingestion API `POST /v1/batches/<kind>`: WebCrypto signed-request check (same decisions as #582 on every int-02 fixture), read-only key registry with a 60 s cache, atomic nonce claim, kill switch, bounded strict JSONL, secret residue check and #583 validation, content-addressed quarantine, idempotent batch rows; local emulation only | `intelligence-worker/src/` | `intelligence-worker/migrations/0001_ingestion.sql`, `intelligence-worker/keys-schema.sql` | [ingestion.md](ingestion.md) |
| #600 SCENO-INT-20 | Batch metadata in INTEL_DB: record ids and digests, provenance (claimed vs observed) and rights per record, a closed batch state machine with an append-only event log, a transactional outbox written in the same D1 batch as the batch row, daily reconciliation of partial writes (kill-switch aware), rollback script; local emulation only | `intelligence-worker/src/metadata.ts` | `intelligence-worker/migrations/0002_metadata_outbox.sql`, `intelligence-worker/rollback/0002_metadata_outbox.down.sql` | [metadata-outbox.md](metadata-outbox.md) |
| #601 SCENO-INT-21 | Queue processing: send-then-record outbox dispatch to INTEL_QUEUE, an idempotent consumer (state-based deduplication, duplicate and out-of-order delivery), dead letters recorded in D1 with a reason, poison messages to the dead-letter queue, owner-signed replay approvals the Worker verifies, a stuck-batch sweep, the daily `dlq_status` row with a 10-day expiry alert, and a separate metrics-only Worker that alone holds a binding on the dead-letter queue; local emulation only | `intelligence-worker/src/queue.ts`, `intelligence-worker/src/approvals.ts`, `intelligence-worker/dlq-metrics/index.ts`, `scripts/intelligence/replay-approval.mjs` | `intelligence-worker/migrations/0003_queue_dlq.sql`, `intelligence-worker/migrations/0005_signed_replays.sql`, `intelligence-worker/rollback/0003_queue_dlq.down.sql`, `intelligence-worker/rollback/0005_signed_replays.down.sql` | [queue-dlq.md](queue-dlq.md) |
| #603 SCENO-INT-23 | Which client files and tests name each Worker API route at one commit, routes no test names, and paths that match no route | `scripts/intelligence/api-map.ts` | none | [api-map.md](api-map.md) |
| #605 SCENO-INT-25 | Consistent and intermittent failures across several trusted runs of one commit, and whether a repair rests on a repeating failure | `scripts/intelligence/intermittence.mjs` | none | [intermittence.md](intermittence.md) |
| #606 SCENO-INT-26 | Client and Worker source coverage: functions and statement lines executed by the client or Worker Vitest suite, or a page in Chromium, over every source file at the commit; execution only, no coverage provider | `scripts/intelligence/source-coverage.ts` | closed check in the module | [source-coverage.md](source-coverage.md) |
| #620 SCENO-INT-40 | Cross-format geometry conformance: one scene through the GLB, USD, DXF, IFC and MVR exporters, read back and compared | `scripts/intelligence/format-conformance.ts` | `schemas/intelligence/domain-receipt.v1.schema.json` | [format-conformance.md](format-conformance.md) |
| #614 SCENO-INT-34 | Whether one approved real model may run in one local runtime, and a rule-graded measurement of its tool calls, output, calculation, grounding, abstention, security, speed and memory; no model is approved | `scripts/intelligence/model-admission.mjs`, `scripts/intelligence/runtime-qualification.mjs` | closed check in the module | [model-admission.md](model-admission.md) |
| #614 real-runtime check | The steps to check the launcher with a real runtime, and a command that lists what the machine still lacks; nobody has run them with a real one | `scripts/intelligence/runtime-preflight.mjs`, `scripts/intelligence/runtime-launch.mjs` | closed check in the module | [runtime-verification.md](runtime-verification.md) |

Shared modules, used by later issues:

| Module | What |
|---|---|
| `scripts/intelligence/json-schema.mjs` | JSON Schema validator for a closed subset. Refuses a schema it cannot fully enforce. |
| `scripts/intelligence/yaml-subset.mjs` | Reader for the YAML subset the workflow files use. Stops by name on anything else. |
| `scripts/intelligence/authority.mjs` | `authorize`, `lintMatrix` and `verifyIngestionRequest` over `docs/intelligence/authority-matrix.json`. Every intelligence component checks its actions here. |
| `scripts/intelligence/schemas.mjs` | `validate(kind, document, options)` for every intelligence record: closed schema plus semantic rules, named error codes. Also `canonicalJson`, `recordDigest`, `manifestDigest` and the id helpers. |
| `scripts/intelligence/resource-plan.mjs` | `checkPlan`, `checkPlanInTree`, `checkCommittedPlan` and `readProductionSources` over `docs/intelligence/resource-plan.json`. Reads production names at check time from a fixed list of files. |

## Conventions

**Paths.**

- Code: `scripts/intelligence/<name>.mjs`.
- Tests: `scripts/intelligence/<name>.test.mjs`, exactly one directory level.
  CI runs `node --test scripts/intelligence/*.test.mjs`; a test file in a
  subdirectory is not matched, and `scripts/ci/test-discovery.test.mjs` then
  fails because no workflow runs it.
- Fixtures: `scripts/intelligence/fixtures/<issue>/`, for example `int-01`.
- Schemas: `schemas/intelligence/<name>.schema.json`.
- Documents and committed evidence: `docs/intelligence/`.

**No npm packages.** The `workflow-lint` job runs these tests without `npm ci`.
Everything under `scripts/intelligence/` imports `node:` built-ins and files of
this repository only. Plain ESM `.mjs` with JSDoc, `node:test` and
`node:assert/strict`, in the style of `scripts/ci/*.mjs`.

**Schema ids and versions.** A schema's `$id` is
`https://scenographist.invalid/intelligence/<name>-v<major>`. The `.invalid`
host is reserved and resolves nowhere; the id is a name, not an address. A
document carries its schema's id and an integer version
(`"schema": { "id": "...", "version": 1 }`). A change that makes an older
document invalid, or changes what a field means, takes a new major: a new `$id`
and a new version, with the old schema file kept while documents of it exist.

The intelligence records of SCENO-INT-03 (#583) carry their version in one
string instead: `"schema": "sceno.intelligence.<kind>/v1"`, in files named
`schemas/intelligence/<kind>.v1.schema.json` (agreed with the sessions that
write them). [schemas.md](schemas.md) has the versioning rules.

**Closed schemas.** Every object schema sets `additionalProperties: false`.
`json-schema.mjs` enforces this and fails closed:

| Error code | When |
|---|---|
| `UNSUPPORTED_KEYWORD` | The schema uses a keyword the validator does not implement. |
| `OPEN_OBJECT` | An object schema lacks `additionalProperties: false`. |
| `OPEN_ARRAY` | A schema that allows arrays has no `items`, or has `prefixItems` without `items` (an open tail). Close a tuple with `items: false`. |
| `REF_CYCLE` | A `$ref` reaches itself through `$ref`, `oneOf` or `anyOf` without reading into the value. Recursion through `items` or `properties` is fine. |
| `UNCONSTRAINED_SCHEMA` | A schema has none of `type`, `const`, `enum`, `$ref`, `oneOf`, `anyOf`, or is a boolean. |
| `BAD_SCHEMA` | A keyword has a value of the wrong shape. |
| `UNSUPPORTED_REF`, `UNRESOLVED_REF` | A `$ref` is not `#` or `#/$defs/<name>`, or names nothing. |
| `SCHEMA_VIOLATION` | A value does not match (from `assertValid`). |

Implemented keywords: `type` (a name or a list, with `integer` and `null`),
`const`, `enum`, `properties`, `required`, `additionalProperties: false`,
`items`, `prefixItems`, `minItems`, `maxItems`, `uniqueItems`, `pattern`,
`minLength`, `maxLength`, `minimum`, `maximum`, `exclusiveMinimum`, `oneOf`,
`anyOf`, `$ref`,
`$defs`. Annotations: `$schema`, `$id`, `$comment`, `title`, `description`. To
use another keyword, implement it in `json-schema.mjs` with tests first.
`format` is not implemented: use `pattern`.

**Deterministic output.** No clock and no randomness. A revision and any
timestamp are inputs. JSON output has sorted keys, two-space indent and one
trailing newline (`canonicalJson` in `json-schema.mjs`). Arrays are sorted
unless their order carries meaning, and the schema says so where it does.

**The "unknown" rule.** Anything that cannot be read from the repository tree
is recorded as the literal status `"unknown"` with a reason. This covers GitHub
rulesets, branch protection, required checks, organisation settings and
billing. It is never guessed and never inferred from a document that describes
it. A value an owner supplies is recorded as owner-supplied with its
provenance, and is not presented as verified.

**Fail closed.** An input a script cannot fully read stops the run with a
named error code. It does not produce output with a part missing.

**No secrets, no network.** Fixtures are synthetic. No tokens, customer data,
account ids, private host names or raw CI logs. Tests make no network request.
Nothing here deploys, provisions, buys or downloads anything.

## Running the tests

```
node --test scripts/intelligence/*.test.mjs
```

No install is needed. The same command runs in the `workflow-lint` job of
`.github/workflows/ci.yml`, after `node --test scripts/ci/*.test.mjs`.

## Rollback

Revert the pull request. Nothing outside the repository changes: no setting,
no deployment, no stored data.
