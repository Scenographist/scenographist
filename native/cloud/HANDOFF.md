# Handoffs from S07 · #415 offline pilot · 12 December 2026

Everything here is offline fixture output from #425 (this folder) and #431 (render). The receiving sessions own the decisions. None of this is a protocol, ledger or policy proposal.

## S06: dry-run meter inputs and capacity assumptions (#361, #376/#381)

**Meter inputs.** `CostEntry` in `budget.ts` carries the #361 attribution keys:

- environment, workload, nodeId, attemptId (null for node-level time);
- kind: `boot | render | warm | idle | retry | storage | transfer | teardown`;
- seconds;
- amount: integer micro-units of one currency, or `micros: null` with a reason;
- time window `{from, to}`;
- rateSource.

Rules the fixture applies:

- Unit cost is the attributable total divided by accepted deliverables, rounded up to one micro-unit. It is `undefined` at zero accepted and `unresolved` while any amount is unknown.
- Customer settlement (`LocalCustomerSettlement`) keys on jobId, settles only a `succeeded` final, and never reads the infrastructure ledger.

**Capacity per attempt** (reference fixture, CPU, from `INVENTORY.md`):

| Item | Preview 320×180×4 | Final 1280×720×16 |
| --- | --- | --- |
| Input take bundle | 9,498 B | 9,498 B |
| Output PNG + metadata | 10,361 + 1,774 B | 44,018 + 1,778 B |
| Raster working set (memory) | 1,843,200 B | 29,491,200 B |
| CPU raster time | 71.8 ms | 1,223.7 ms |

- A film frame is 348,793 B at 320×180 and 5,541,433 B at 1280×720 per EXR master.
- PNG sizes move by a few bytes with the engine-digest string embedded in the file: 10,376 / 44,033 B with `pinned-reference`.

**Host lifecycle the scheduler can read** (`Capabilities.host`): display name (not unique), region, `expiresAt`, image revision and manifest digest. The agent refuses an assignment whose `limits.wallClockMs` exceeds `expiresAt − drainMs − now`, sending a `refused:` failed final at once, and stops claiming at the drain point. A scheduler that already filters by remaining host time avoids those refusals.

**Mock behaviours to confirm or replace with F1/F2:**

- enrollment refuses an unsupported image revision without consuming the code;
- a late completion from a superseded attempt is refused;
- an identical duplicate final is acknowledged once.

## S01: runtime-policy dependencies (#372)

- The cloud node runs only allowlisted, Scenographist-controlled recipes. The job process environment is limited to `PATH/HOME/TMPDIR` (`native/agent/execute.ts`), so a job has no binding, key or destination with which to call a hosted model.
- What #372 enforcement must cover for the pilot:
  - the control-plane paths that assign `render.still@1` / `render.frame@1` to an enrolled cloud host;
  - the attempt-scoped artifact transfer (owner-authorized infrastructure, which must keep working);
  - zero managed-model invocations at submit, replay and fallback.
- The agent cannot enforce the last point itself; it belongs to the Worker side.
- A pilot run stays behind the separate #415 approval. Until then, `provisioningPlan` returns `blocked` with the seven owner gates.

## S12: Q1 receipt mapping (#404 at `4f45bf9`)

**Farm target: possible false pass.** `CPU_BACKENDS` is `["cpu","llvmpipe","swiftshader","software"]` and matches exactly. A receiver record with `device.backend: "cpu-reference"`, which is the label this renderer uses, or `"CPU reference"`, evaluates to **pass** for `farm`. Checked by running `evaluateTarget` from #404's head on 11 December. Suggestions:

- match CPU by prefix or substring; or
- require an explicit GPU flag; or
- take the backend from #431's `outputBackendRecord`, whose `deviceExecution` is false for any CPU run.

**Still → farm row fields:**

| Q1 field | Source |
| --- | --- |
| `takeId`, `takeDigest` | `metadata.take` |
| `identities.cameras` | `[metadata.camera.id]` |
| `device.backend` | `outputBackendRecord.executed` |
| `checks` | the #431 comparison metrics, each with its tolerance (`fidelity: "measured"`) |
| `evidenceLink` | a commit- or digest-pinned record |

Today every still record is `source.kind: "fixture"`, so the farm row stays `pending` / `awaiting-device`.

**Film:**

- Q1 `filmFrames` is zero-based and end-exclusive. #411 plans use inclusive `{first, last}`, so `frameRange = {start: first, end: last + 1}`.
- The synthetic `s12TransitionPlan` covers frames 0–47 → `{0, 48}`, while the #404 synthetic expectation is `{24, 72}`. This is a fixture-content difference, not a convention difference. Neither is the released three-room take (#374/#363).
- Identities also differ: `cam-1` / `cue-hold-b` here vs `cam-arrival` / `cam-dwell` / `cue-transition` there.
- `packageDigest` waits for S05's published manifest. Our `manifestDigestOf` is only the local sequence manifest digest.
- The local receiver is ffmpeg/ffprobe, a decoder rather than a named film workflow, so the film row stays `pending` (#148).

## Outstanding GPU and film receiver evidence (task 100)

| Evidence | Exact prerequisite |
| --- | --- |
| Accelerated still (preview and final) | Owner approval of all seven #415 gates, plus a GPU renderer in `GPU_RENDERERS` with a passing self-check on that node |
| Comparison against the CPU reference | The accelerated outputs above, compared with `compareStills` against `native/render/fixtures/reference-still.json`, both records attached |
| Cold/warm timings, device, driver, VRAM | The real run, recorded in `runTemplate` (private) |
| Teardown and bill | Provider console verification, then a dated invoice moved through the `billTransition` states |
| Film receiver | A named receiver and version (#148) reading the released take's frames, with the canonical take frozen (#374/#363) |
| Q1 film and farm rows | The above, plus S05's package digest and S12's #404 merged |
