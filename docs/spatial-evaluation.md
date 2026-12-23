# Held-out spatial evaluation for #416

This covers the held-out fixtures and offline evaluation for #416 ("Prototype doorway-aware, reversible layout alternatives"). Alternative generation belongs to the #416 owner, and nothing here generates candidates. What this adds:

- a hand-computed held-out plan with three variants;
- a local contract for the plan, its expected answers, a generator's response and the evaluator's result;
- mocked responses;
- an offline evaluator and runner.

It makes no model calls, no network calls and no spend.

| File | What it holds |
| --- | --- |
| `shared/spatial-eval/contract.ts` | The plan, expected answers, response and result types (`v0-local`) |
| `shared/spatial-eval/evaluate.ts` | Scoring, built on the existing TS geometry baseline |
| `shared/spatial-eval/runner.ts` | Seeds, stability, timing and the report |
| `evals/spatial/doorway-fixture.ts` | The three-room plan, the no-scale and conflict variants, and hand-computed answers |
| `evals/spatial/mock-responses.ts` | One correct mock, one seed-ordered (unstable) mock, and eleven faulty mocks |
| `worker/test/spatial-heldout.test.ts` | Tests for items 31–50 |
| `script/evaluate-spatial.ts` | Writes the JSON report locally |

## The fixture

There are three rooms (A, B, C) and a store (D), all in metres. The plan's input revision is 7, its tolerance is 1 mm and its minimum clear width is 0.9 m.

Openings, with widths measured as the gap between flanking wall pieces:

| Opening | Rooms | Width | Notes |
| --- | --- | --- | --- |
| `op-ab` | A–B | 1.0 m | Measured |
| `op-ac` | A–C | 0.6 m | Undersized |
| `op-bc2` | B–C | 1.0 m | |
| `op-bc` | B–C | 1.2 m | |

Rooms C and D share wall `w-cd`, which has no opening, so they are not connected.

The route `r-main` visits s1 (A), then s2 (B), then s3 (C), then returns to A. The return is the repeat visit. The segments are `seg-1`, `seg-2` and `seg-3`.

A movable plinth stands 0.3 m in front of `op-bc`, which blocks the designer's intended route. The exhibit `ex-locked` is locked by the designer.

Expected answers, written by hand as closed forms:

| Case | Answer |
| --- | --- |
| Intended route | 3+3+√10+2√20+5+3 = 26.106 m, infeasible (the plinth blocks `seg-2` and `seg-3`) |
| `reroute-bc2` | Through `op-bc2`, nothing moved, 20.311 m. Ranked first. |
| `move-plinth` | Through `op-bc`, plinth moved, 26.106 m. Ranked second. |
| No scale | Refuse with `missing-scale`, missing "plan scale", zero edits |
| 1.3 m minimum width | Refuse with `incompatible-constraints`, citing `op-ab` and `op-ac`, zero edits |

Each expected-answer set carries the SHA-256 of its canonical plan and its family ID. The evaluator returns `label-mismatch` and scores nothing if either one differs. A response for another input revision returns `stale`.

## Evaluator result (the contract for the #416 owner)

The evaluator checks a response in this order:

1. **Labels.** The plan digest, family and fixture ID must match, or the result is `label-mismatch`.
2. **Revision.** The response must be for the plan's input revision, or the result is `stale`.
3. **References.** Every opening, segment, object and constraint ID the response cites must exist, and every segment needs a route. Otherwise the result is `reference-error`, and coverage and ranking are not scored.
4. **Refusal.** The reason must match the expected one, the citations or missing items must match, and the response must return zero edits.
5. **Each candidate.** These are hard checks:
   - a locked object was moved;
   - an opening is under the minimum width;
   - a route leg comes closer than half the minimum width to an object (checked with `routeClearance`);
   - the route is disconnected;
   - the declared moves differ from what the operations do.

   The candidate's claimed length is also compared with `routeDistance` and with the hand-computed answer.
6. **Coverage.** At least two distinct feasible candidates, matching every expected alternative.
7. **Explanation.** Scored separately: the constraint IDs each candidate cites must include every required one.
8. **Ranking.** The order of the feasible candidates must match the expected order.

## Baseline comparison

`baselineRows` runs the existing TS geometry (`passageWidth`, `routeDistance`, `routeClearance`) on the same inputs:

- On the three-room and conflict plans it matches every hand-computed row: widths, usable, undersized and unconnected openings, before length, before feasibility, and both alternative lengths.
- On the no-scale plan it fails. It has no scale check, so it reads the widths as metres. This is a recorded gap, not a fix.

## Report

`npx tsx script/evaluate-spatial.ts [samples]` writes:

- totals;
- every failure with its reasons;
- stability across seeds 1–3;
- the baseline rows;
- synthetic and professional review counts, plus disputed rows with both judgments;
- timing.

Timing covers local evaluator time only, at 3, 13, 103 and 1003 objects. It records p50 and p95 by nearest rank, the sample count and the host runtime. It is not generator time and not a GPU benchmark.

Cost is `unresolved`: no generator has run, and #150's cloud GPU has no approved rate. Professional review is `pending` until a designer scores usefulness and correction effort.

Here is a local run on Node 22, linux-x64, with 30 samples per size. These are illustrative values for this host, not acceptance figures:

| Objects | p50 (ms) | p95 (ms) |
| --- | --- | --- |
| 3 | 0.23 | 0.60 |
| 13 | 0.18 | 0.41 |
| 103 | 0.41 | 0.74 |
| 1003 | 2.44 | 3.46 |

## Open for the #416 owner

- **Response trace.** No published trace exists yet. The response type here is a local stand-in. Replace it with the #416 record when one is published, and keep the result fields.
- **The three gaps S08 listed on #416.**
  - Provenance: the fixture uses `measured`, `authored` and `unknown`.
  - Tolerance: the fixture uses `toleranceM`.
  - Segment IDs: the fixture defines `seg-N` on the route. S08's sheets do not mint segment IDs.
- **What the fixture does not cover.** Applying, undoing and freezing a take are covered by #394's editing continuity tests (#413), not here.


## Actual bounded generator (S08 B3)

`shared/spatial-eval/generate.ts` now produces actual proposals using this
existing response contract. It imports no mock responses or expected answers.
`previewAlternatives` snapshots and hashes the input, returning the original
family/revision, metre scale, explicit tolerance, per-opening supplied evidence
and widths, route/stop/segment IDs, response and `applied:false`. Evidence is
supplied by the author; this does not establish a survey or native admission.

The bounded domain is one floor with convex non-overlapping rooms, up to16
rooms/32 openings/500 plan boxes/32 visits, disjoint global identities and valid
flank/room/stop references. Straight route legs pass only through explicit
width-valid openings and must not intersect walls. Shared walls do not make a
passage. Up to64 policies use a consistent opening for each room pair, including
repeat visits. An unlocked blocker may move to one of49 deterministic in-room
locations, checked continuously against the route and against walls/objects.
Locked blockers cannot move. No arbitrary concave venue or exhaustive search
claim is made. An exhausted bound is explicit; finding fewer than two feasible
proposals returns a refusal with **zero** candidates/edits.

Rank is walking length, then number moved, canonical route and operation tie
breaks. The seed is recorded and breaks equal-distance placement ties. The
original route can be supplied explicitly; otherwise the documented baseline
uses widest parallel openings before breadth-first room traversal. Before and
after lengths use full centreline polylines. Each candidate cites all declared
hard constraint IDs and carries actual move operations and moved identities.

```sh
node --import tsx script/generate-spatial.ts 30 > /tmp/actual-generator.json
npm run test:worker -- worker/test/spatial-alternatives.test.ts worker/test/spatial-heldout.test.ts
```

Committed receipt: `docs/spatial-evaluation/2026-12-15-generator.json`.
All12 real-generator/held-out evaluations pass over four seeds; professional
review remains0, not simulated success. The fixture produces a20.311447m
reroute without moving objects and a26.10655m route after relocating only the
plinth. The existing independent hand-computed labels and evaluator are
unchanged. Missing-scale and1.3m-minimum cases return exactly the expected
refusals with no edits. The added test also catches a locked blocker, absent
passage, duplicate IDs, invalid refs, off-venue geometry, stale revision,
malformed baseline and excessive work.

The receipt times actual generation including validation:30 samples per3/13/
103/403-object case on Node22.23.4, Apple M3 Pro macOS arm64. It does not time
the old evaluator's early label-mismatch path. Hardware/OS scheduling affects
these local measurements; no mobile performance or designer usefulness claim.

This is the pure proposal/preview increment. Studio presentation, authoritative
scene-to-plan mapping and revisioned Apply of both route and object edits,
reopen/undo/lost-ack replay still require engineering. Do not send a standalone
plan's move list directly to a scene or treat the input revision alone as
geometry authorization. Existing plan IDs are reused; no scene/take schema,
source provenance, #494 shared opening-fit decision or held-out labels changed.
