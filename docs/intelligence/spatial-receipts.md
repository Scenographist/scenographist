# Spatial receipts for experience routes (SCENO-INT-11, #591)

`scripts/intelligence/spatial-receipts.mjs` writes one
`sceno.intelligence.domain-receipt/v1` record ([schemas.md](schemas.md), #583)
per authored experience fixture. Each record has check
`spatial.experience-routes` and domain `spatial`. It reuses the experience
geometry checker of #496 (`scripts/check-experience-geometry.py`), which works
every route out again from the authored journey and the source scene, and it
compares those values with what the product wrote.

**This is geometry evidence about synthetic authored fixtures.** It is not a
safety, egress, accessibility or building-code assessment, and it says nothing
about a real venue.

## Run

The `experience-geometry` workflow does this. The checker writes its
recomputed values with `--report`, then one step builds the receipts. They are
written at the top level of `test-results/experience-geometry/`, because the
checker counts the files one level down, and they are uploaded in the
`experience-geometry` artifact.

```bash
npm ci
node --import tsx script/evaluate-experience-geometry.ts test-results/experience-geometry
python scripts/check-experience-geometry.py test-results/experience-geometry --self-test --report test-results/experience-geometry/route-report.json
node scripts/intelligence/spatial-receipts.mjs test-results/experience-geometry --route-report test-results/experience-geometry/route-report.json --out test-results/experience-geometry --tested-sha "$(git rev-parse HEAD)"
node --test scripts/intelligence/spatial-receipts.test.mjs
```

`--source` defaults to `tests/fixtures/experience`. `--expect` lists the
fixtures that must be present and defaults to the five that have visitor
routes (`ROUTE_FIXTURES`); add a new one there. Route receipts of an earlier
run are removed from `--out` first, so none outlives a refusal. `--report` records the main
run only: the checker's self-test mutants are never written to it.

## Measurements

The expected values come from the authored source, from the checker's
recomputation, or from this builder's own comparison. The actual values come
from the product outputs (`exhibition-layout.json`, `geometry-analysis.json`
and `visitor-routes.csv`).

| Name | Quantity, unit | Expected | Actual | Tolerance |
|---|---|---|---|---|
| `routes.in-order` | count | number of authored routes | routes whose id is at the authored index in all three outputs | 0 |
| `routes.count` | count | number of authored routes | routes in the layout | 0 |
| `routes.count-analysis`, `routes.count-schedule` | count | number of authored routes | routes in the analysis, rows in the schedule | 0 |
| `route.<id>.waypoints-in-place` | count | authored points | layout points and analysis waypoints equal to the authored point at the same index (builder's own comparison) | 0 |
| `route.<id>.waypoint-count` | count | authored points | the longer of the layout and analysis lists | 0 |
| `route.<id>.distance` | length, m | polyline length (checker) | layout `lengthM` | 1e-9 |
| `route.<id>.distance-schedule` | length, m | the same | `Distance (m)` in the schedule | 1e-9 |
| `route.<id>.clearance` | length, m | smallest plan distance from the centreline to a scene obstacle (checker) | layout `clearanceM` | 1e-9 |
| `route.<id>.clearance-schedule` | length, m | the same | `Centreline clearance (m)` in the schedule | 1e-9 |
| `route.<id>.corridor-width` | length, m | twice the clearance (checker) | layout `centredCorridorWidthM` | 1e-9 |
| `route.<id>.corridor-width-schedule` | length, m | the same | `Centred corridor width (m)` in the schedule | 1e-9 |
| `route.<id>.target-width` | length, m | authored `targetWidthM` | layout `targetWidthM` | 0 |
| `route.<id>.target-width-schedule` | length, m | the same | `Target width (m)` in the schedule | 0 |
| `route.<id>.below-target` | count | 1 when the recomputed width is below the authored target (builder's comparison) | layout `underTarget` | 0 |
| `route.<id>.name`, `route.<id>.assumed-speed`, `route.<id>.assumed-travel` | count | 2 | matches with the authored route, one in the layout and one in the schedule. Without an authored speed both must be empty; travel is distance over speed | 0 (speed and travel compared at 1e-9) |

Two exported scenes have an authored speed: `experiential-retail` (0.7 m/s) and
one of the two routes of `festival` (1.2 m/s). The rest have none, so both rules
are checked on what the product writes. These are test values, not walking-speed
advice.

1e-9 m is the checker's own tolerance (`TOLERANCE_M`). The builder refuses a
route report made with any other tolerance.

`oracle` is `check-experience-geometry` at
`sha256-<first 16 hex of the checker file>`. The checker shares no code with
the TypeScript writer. `receiver` is `null`.

## Outcomes and refusals

- **Failed:** a measurement fails, including a route missing from an output.
  The receipt is written and the command exits 1.
- **Incomplete:** a route has no checker value, or a value is absent or `null`
  (a scene without obstacles has no clearance). Those measurements are
  `unmeasured`. Exit 1.
- **Refused:** exit 2, nothing written.

| Code | When |
|---|---|
| `REPORT_DIGEST_MISMATCH` | The route report read another source or layout than the files on disk |
| `REPORT_UNBOUND` | A report entry has no `sourceSha256` or `layoutSha256` |
| `UNEXPECTED_FIXTURE`, `DUPLICATE_FIXTURE` | A reported route that is not authored, or one reported twice |
| `UNSAFE_PATH` | A fixture, source or route name outside its pattern (no `/`, no `..`), or a fixture directory that is a symbolic link |
| `MALFORMED_REPORT`, `NON_FINITE` | Not JSON (including `NaN`), another report schema or tolerance, a schedule without the route columns, an unterminated CSV quote, outputs not in metres, or a non-finite value |
| `MISSING_INPUT` | A file is absent, the report lists no routes, or it has no route from an expected fixture or from a built one that has visitor routes |

## Fixtures

`scripts/intelligence/fixtures/int-11/` holds real output and the matching
route report for two fixtures:
- `authored-museum`: one route, four waypoints, below target;
- `authored-immersive-installation`: two routes, one blocked at the centreline.

It also holds their authored sources. The tests apply the #496 mutation
classes to copies, rebinding the report's digest so that only a measurement
can catch the change:
- a reversed route, which keeps its length;
- a reversed journey in the analysis only;
- an inverted below-target flag;
- a wrong distance in the layout and in the schedule;
- a corridor 1 mm too wide;
- swapped routes;
- a route dropped from the layout.

A route the checker did not report makes the receipt incomplete. If the report
leaves out every route of a built fixture, the whole run is refused,
because that fixture would otherwise get no receipt.

**Trust.** The receipt trusts the route report. Someone who edits the outputs
and the report consistently gets a pass; the workflow makes the report and the
receipts in one job.

## Opening schedule

The opening receipt compares the actual BIM CSV to an independently authored
schedule. Each of the 17 cells, row identity, uniqueness, row width and sort
order are checked. Numeric cells carry metres or degrees and have zero
tolerance against the expected six-decimal CSV value. The Fit cell has a
separate exact match. The scene input, expected schedule and actual CSV are
bound by digest to the tested commit.

The synthetic wall is 6 m long, 0.2 m thick and 3 m high. Each 1 m by 1 m
opening tests one of four boundaries (end, centre line, sill and head), at 1 mm
and one nanometre below or above. At exactly 1 mm and below, Fit reads
`within host wall`. At 1 mm plus one nanometre it shows the applicable excess
even though the displayed dimensions round to the same value. This is the
geometric convention in #494 for this software check. It provides no evidence
of building-code, accessibility or safety compliance.

```bash
node --import tsx script/evaluate-opening-receipts.ts test-results/experience-geometry "$(git rev-parse HEAD)"
node --test scripts/intelligence/opening-receipts.test.mjs
```

The independent fixture covers axis-aligned walls. Existing #494 tests
separately cover translated and rotated placements.

## Equipment fit

`scripts/intelligence/equipment-receipts.mjs` writes one record per authored
fixture, check `spatial.equipment-fit`. For each equipment item it checks:

| Measurement | Expected | Tolerance |
|---|---|---|
| `in-venue`, `in-zone` | 1 when the item's plan box lies inside the venue or its assigned zone, worked out by `fitsInside` | 0 |
| `object`, `placed-as-authored` | the authored object, zone and position | 0 |
| `<schedule>.width`, `.depth`, `.height` | authored size in metres, in the installation, AV and graphics schedules | 0 |
| `<schedule>.count`, `.in-order` | the authored items of that kind, in order | 0 |

An item that does not fit is not a failure: the receipt passes when the product
says so. In all five fixtures the screen overhangs its zone, and in
`authored-exhibition` the arrival graphic also overhangs the venue.

The product walks the item's outline and asks whether every part of it lies in
the zone. `fitsInside` shares no code with it: a box fits when its centre is
inside the zone and no part of the zone boundary reaches into the box. Both
catch a notch or spike that misses every corner. Edges may touch, and an
overhang up to 1e-9 m counts as touching. Between 0.9e-9 and 1.1e-9 m the
receipt's answer is `unmeasured`.

The tests hold 20 hand-worked cases, 1,500 seeded placements compared with the
product, 2,000 placements in turned zones whose overhang is known by
construction, and 11 altered outputs. They and the review of #923 found faults
in the earlier rule, which used the `polygon-clipping` library: an item flush
with its zone edge could be reported outside it, reported inside it when 1 mm
over, or stop the whole analysis with an error. `polygonWithin` no longer uses
the library, and neither do stand areas and overlaps: see
`docs/experience-geometry.md`.

This is plan geometry of synthetic fixtures. It is not a clearance, access,
loading or safety assessment.

```bash
node scripts/intelligence/equipment-receipts.mjs test-results/experience-geometry --out test-results/experience-geometry --tested-sha "$(git rev-parse HEAD)"
node --import tsx --test scripts/intelligence/equipment-receipts.test.ts
```

## Material schedule and A/V inspector

`scripts/intelligence/schedule-receipts.mjs` writes both. Every text comparison
is a count of 1 when equal, with zero tolerance.

**`spatial.material-schedule`**, one per fixture, six in all. It checks every
cell of `material-assignments.csv`, every text cell of the three equipment
schedules, and the number and order of rows. Expected values come from the
authored JSON scene. For `authored-material-assembly`, which is authored in
TypeScript, the four rows are written out by hand: a part takes its own finish,
then its parent part's, then the root's; an authored child inherits nothing.

**`spatial.av-inspector`**, one per case (`known`, `missing`, `generated`,
`rolled`, `changed`). For each of the 11 answers it checks the value, label,
unit, the inputs it is made from, and whether it is `measured`, `assumed` or
`blocked`. It also checks the state, source and value of the seven inputs, and
the unresolved questions. The numbers are worked out by hand from the authored
positions as right triangles, within 1e-9 m or 1e-9 degrees.

The tests alter real output one value or row at a time, and every change must
stop the receipt from passing. A missing file, fixture or case is refused with
exit 2, and no earlier receipt is left behind.

These are synthetic fixtures. The receipts say nothing about real equipment, a
venue, sight lines for an audience, or the finish or fire rating of a material.

```bash
node --import tsx script/evaluate-av-inspector.ts > test-results/experience-geometry/av-inspector.json
node scripts/intelligence/schedule-receipts.mjs material-schedule test-results/experience-geometry --out test-results/experience-geometry --tested-sha "$(git rev-parse HEAD)"
node scripts/intelligence/schedule-receipts.mjs av-inspector test-results/experience-geometry --out test-results/experience-geometry --tested-sha "$(git rev-parse HEAD)"
node --import tsx --test scripts/intelligence/schedule-receipts.test.ts
```

## Not covered yet

- Fit of tilted items (the product uses a wider approximation, so the receipt
  marks them unmeasured), and fit in height.
- Fit and sizes in the material-assembly fixture. `check-experience-geometry.py`
  still compares its sizes.
- In the A/V report: which scene objects were bound, input labels, and the text
  of references, notices and questions. `check-av-inspector.py` checks the
  labels and that a reference is present.
- A/V setups that are off axis. The five authored cases all face the screen
  squarely.

## Rollback

Revert the commit. Nothing in the product, migrations, deployment or stored
data reads these receipts. Without `--report`, the checker behaves exactly as
before.
