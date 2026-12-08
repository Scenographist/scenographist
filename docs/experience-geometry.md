# Portable experiential geometry (#47)

This extends S07's merged #73 foundation. The five discipline values, portable
version-1 planning schema, existing handoff filenames and scene persistence are
unchanged. The owner decision between dedicated disciplines and optional presets
in [experience-domains.md](experience-domains.md) remains pending. These modules
can be called from either architecture; they do not register a setting, render a
panel, save a plan or activate a workflow.

## Reusable entrypoints

| Module in `shared/lens/experience/` | Input and derived result |
| --- | --- |
| `journeys.ts` / `analyzeJourneys(plan, scene)` | Existing portable plan and validated scene objects/bounds. Cumulative waypoint chainage; positive-length interior/boundary zone visits; start/end zone relationships; distances to arrival/exit reference points; full-segment object clearance with assumed-width corridor flags; segment crossing/touch/overlap including self-contact and backtracking; pairwise corridor gaps. |
| `exhibition.ts` / `analyzeExhibition(plan, scene, options?)` | Existing zones/equipment/grid. Optional explicit venue polygon and grid yaw. Booth/exhibitor areas, full polygon containment, grid vertex offsets, clipped union utilization, zone overlap/shared-edge/point-touch/gap, dwell area/world extents, equipment bounding-footprint containment and graphics/signage bounding faces. Route centreline and assumed-width corridor containment are checked against the venue. |
| `exhibition.ts` / `venueGridPoint(...)` | Explicit point/origin/spacing/yaw. Returns snapped candidate and offset without moving a source object or changing its dimensions. |
| `audiovisual.ts` / `surfaceGeometry`, `viewingAnalysis` | Explicit rectangular flat surface pose/size and viewer position. World corners/normal, area, physical aspect/diagonal, distance/incidence, projected horizontal/vertical angular spans and front/back/coplanar side. |
| `audiovisual.ts` / `projectionGeometry` | Explicit throw-ratio range, evidence label/reference, lens reference position and flat surface. Ideal distance range, front/back on-axis candidate positions, measured lens-to-centre/normal distances, and a ratio comparison only when on axis. Off-axis compatibility stays null. |
| `audiovisual.ts` / `ledSurface`, `fitImage` | Explicit cabinet dimensions/counts and optional native pixel counts; or explicit image aspect and available rectangle. Physical LED size/area, supplied-pixel resolution/pitch or null unknowns; aspect-preserving fit without crop/stretch. |

`FlatSurface`, `ProjectionInput`, `LedCabinetLayout`, `InputEvidence`,
`ExhibitionOptions`, `ZoneRelationship`, `RouteIntersection`, `ZoneVisit` and
`JourneyAnalysis` expose the contracts without changing `Scene`.

```ts
import { analyzeJourneys } from '../shared/lens/experience/journeys';
import { analyzeExhibition } from '../shared/lens/experience/exhibition';
const journeys = analyzeJourneys(plan, scene);
const exhibition = analyzeExhibition(plan, scene, { venue, gridRotationDegrees: 0 });
```

## Coordinate, measurement and numerical contract

Positions and lengths are metres, areas square metres, angles degrees. Plan
coordinates are X/Z; Y is up. Existing scene object poses are world-space even
when `parentId` provides organizational hierarchy: ancestors are not composed a
second time. Grid yaw and surface rotation use the existing scene ZYX helper
(X applied first, then Y, then Z). Local surface +X is right, +Y up and +Z the
front normal. A screen surface input is its optical/visible plane centre, not an
object box's front face inferred from thickness.

Closed-segment contacts include touch and collinear overlap. Ordinary consecutive
route vertices and a closed loop's ordinary last/first contact are excluded from
self-conflicts; adjacent reversal is retained. Shared vertices between distinct
routes may yield one record per contacting segment, with segment indexes and
chainage. The count is **segment contacts**, not unique physical junctions.
Interior/boundary zone visits represent positive travel lengths; a zero-length
touch is not inferred as dwell. Arrival/exit reference distances do not establish
door width, access permission or traversable connectivity.

All plan vertices are bounded to ±10,000 m; polygons have 3–64 vertices and use
the existing simple-polygon validity rule (area greater than 1e-9 m²). New scene
analyses reject more than 1,000 objects, malformed objects and duplicate object
IDs before calculation. Plan arrays retain the original schema limits. Object
analysis additionally bounds positions to ±10,000 m, rotations to
±360,000° and sizes to 1e-6–20,000 m; standalone grid spacing is 1e-6–20,000 m.
The estimated work budget is two million comparisons; over-budget input fails before
the nested analysis. Intersection, zone-relationship and route-pair detail lists
are capped at 1,000 with complete count/truncation flags. Plan contact tolerances
are 1e-9 m; these are floating-point calculations, not exact-arithmetic proofs.
Sub-tolerance segments use point-contact semantics to avoid squared-length
underflow; a regression checks that finite tiny routes never return NaN contacts.
The shared shoelace area now subtracts a vertex origin first, preserving small
footprint precision far from zero. Source geometry is never rounded or mutated.

Utilization is the **union of booth/exhibitor polygons clipped to the venue**.
Overlapping allocations count once; clipped outside pieces do not count, and
Boolean output holes are subtracted. It is distinct from summed declared stand
area. Full-polygon difference catches a stand crossing a concave notch even when
all its vertices lie in the venue. Dwell width/depth are world-axis extents,
not an inscribed usable rectangle. Equipment uses the existing yaw-box footprint
or conservative world AABB for tilt, not measured mesh geometry. Graphic/signage
rows use the existing `graphics` kind and local bounding width × height, preserving
object IDs and visual-only provenance; they do not specify bleed or fabrication.

## Explicit AV inputs and limits

The throw calculation uses distance/image width, consistent with the definition
in [Epson's projection reference](https://files.support.epson.com/pdf/specs/specifications_ebpu2220series_en_r103.pdf).
No numerical equipment specification from that reference is copied into the
fixtures. Real lenses can have model-specific offsets and distance conventions;
the ideal range is not a recommendation or a replacement for the manufacturer's
calculator, lens/shift/focus data and receiving application acceptance.

Every lens/cabinet calculation requires explicit input evidence. The
`manufacturer` label means the caller supplied that assertion and a reference;
the algorithm does not verify its truth. All five new fixtures use synthetic
`explicit-input` parameters and **unknown equipment power**, not invented
manufacturer models or ratings. Existing equipment schedules retain their
caller-supplied source labels; those labels alone do not establish verification.
Native LED pixel counts remain null when absent. No processor capacity, brightness,
optical distortion, curved surface, blend/warp, acoustic performance, electrical
compliance, crowd capacity, human behavior, fire safety or accessibility approval
is calculated. Off-axis/coplanar unknowns are kept explicit rather than passed.

Boolean area operations reuse [polygon-clipping](https://github.com/mfogel/polygon-clipping)
**0.15.7**, MIT, exactly pinned with npm integrity and transitive locks
(`splaytree` 3.2.4, MIT; `robust-predicates` 3.0.3, Unlicense). No CDN or network
request is used by the modules. Distributed notices are retained in
`client/public/third-party/experience-geometry.txt`.

## Original reference scenes and reproduction

| Fixture | Route lengths (m) | Allocated union / venue (m²) | Deliberate analysis case |
| --- | --- | --- | --- |
| Museum | 18 | 16 / 240 | Sequential zones and separate dwell area |
| Immersive installation | 18, 18 | 112 / 400 | Crossing routes and overlapping allocations |
| Exhibition | 8 | 20 / 130 | Concave venue notch crossed by stand and route |
| Festival | 36, 36 | 200 / 1200 | Parallel assumed-width corridors overlap |
| Experiential retail | 14.5 | 18 / 120 | Shared stand boundary and turned route |

The fixture JSONs are under `tests/fixtures/experience/`. They are original
authored analytic inputs using existing stage scenes, not surveyed venues,
provider assets, professional installation approvals or new discipline support.
They preserve a nested object reference and a visual-only screen. Shared AV
oracles use a 4 × 2.25 m plane, explicit ratio 1.2–2 (ideal 4.8–8 m), and explicit
6 × 4 half-metre cabinet inputs (3 × 2 m). These values are test assumptions.

```sh
npx vitest run worker/test/experience-domains.test.ts worker/test/experience-computation.test.ts
npx vitest run --config vitest.client.config.ts client/src/test/experience-computation.test.ts
node --import tsx script/evaluate-experience-geometry.ts /tmp/experience-geometry
python3 scripts/check-experience-geometry.py /tmp/experience-geometry --self-test
```

The evaluator runs the actual existing schedule writer plus the new modules:
five original scenes × nine files plus one material-hierarchy fixture × eight
files = 53 files. The added schedule preserves explicit/inherited part material
keys, optional palette labels, unassigned authored children and visual-only
provenance using existing scene semantics. Independent CPython JSON/CSV readback checks
known areas/lengths/ratios, stable object references, visual-only provenance and
unknown power. Six negative controls reject wrong area, wrong units, invented
known power, a missing schedule, changed material inheritance and forged provenance. A lightweight experience-geometry CI job
repeats that readback; Worker/client tests run in their existing jobs. No new
provider, infrastructure or paid operation is involved.

## Observed validation

Initial local checks on refreshed main `b7e80d5`: 671 Worker tests (33 new computation
cases), 165 client tests (three new cases), all three TypeScript targets, three
security checks and dependency audit with zero findings passed. The direct
Chromium module test and all five World cases passed together (six cases, 22 s).
The initial full fast local run had 30 passed / three existing skips / three
failures: the failures were HTTP 429 at fixture registration before World
assertions. The existing pacing fix is already in pending #88 and is not
duplicated here. The initial module-test attempt used the wrong Vite root and
returned 404; it now uses the existing allowed project source paths, with no
filesystem-policy change. Exact PR-head full CI results are recorded on #47/PR.
The later finite-tiny-route regression failed before correction; after the
point-contact guard, all 45 focused Worker cases (34 new plus 11 existing), three
client cases, TypeScript targets and the 40-file independent readback passed.

## Integration coordination

S08's claim/evidence is recorded on #47 for S07. Once the owner confirms the
architecture, a thin adapter can supply the already validated plan/scene and
explicit optional AV/venue inputs, then display these derived results through the
existing lens/viewport/export interfaces. Persisted fields, reference checks,
undo/history, presets, integrated overlays/panels and package selection still need
the agreed architecture; this PR does not preempt those decisions or claim they
have shipped. S07's existing schema/analysis/handoff APIs remain intact.
