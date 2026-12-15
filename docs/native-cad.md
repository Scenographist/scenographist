# Native planar and analytic CAD evaluators

These are free, bounded, Scenographist-owned **pure evaluators** for #378/#382.
They do not modify scenes, charge credits, call a provider, replace CAD v1 or
claim a reviewed fabrication result. The existing stateless CAD API and flat
STEP writer are unchanged. Preview → persisted Apply/replay/undo and #374
admission/publication remain integration work under #41.

## Supported domain

`shared/native-cad/planar.ts` accepts explicit version2/metres, unique feature
IDs, integer revision, explicit geometric tolerance, an orthonormal workplane,
a closed rectilinear outer loop, disjoint through-openings, extrusion and
non-overlapping blind pockets from the positive extrusion face. Input winding
is normalized. Oblique edges, open/self-intersecting profiles, touches,
unsupported overlaps and pockets reaching the back face are refused by name.
This increment does **not** cover arbitrary straight-edge profiles.

A bounded coordinate decomposition evaluates occupied regions, then emits
only their exterior boundary. Vertices and half-edge twins are shared across
faces. There are no coincident interior faces or disconnected cuboid solids.
Both an explicit manifold check and connected-shell check run before returning.
Logical feature IDs survive parameter changes; `derived-face:*` indices are
only tessellation bookkeeping, never durable feature identity.

Limits:65 points/closed loop,8 holes,8 pockets,16,384 decomposition cells,
32,768 boundary quads; coordinates/dimensions bounded by schema. The supplied
workplane must have unit orthogonal basis vectors. Its normal is their cross
product; coordinates are mapped exactly once. Tolerance is explicit from
1e-9m to1mm; it never snaps or changes authored dimensions.

The 2×1×.1m panel has a .5×.2 corner notch, a .3×.2 through-opening and a
.4×.3×.05 blind pocket. Volume is .178m³, area4.45m². Its connected shell has
114 vertices/228 triangles, two oppositely oriented incident triangles per
edge, and Euler characteristic0 for its single through-opening.

## Analytic geometry and display geometry

`shared/native-cad/analytic.ts` accepts version3 cylinder or rectangular plate
with an offset circular through-bore. A circle/cylindrical surface retains
its exact radius, support frame, feature ID and inside/outside orientation.
Analytic volume, area and centroid do not depend on tessellation. Surface
parameters are not a completed STEP B-rep or receiving-tool result.

Display rings use the minimal uniform segment count satisfying
`r*(1-cos(pi/n)) <= requestedChordError`. The segment budget is3–4096; an
unachievable bound fails explicitly. A rectangular ring adds outer-boundary
corner vertices without adding circle subdivisions or changing its radius.
Coarse/fine previews retain the same analytic identity. The display mesh is
closed and oriented, but its polygonal bore has its own approximate volume.

For radius.10m,23 segments give radial error<=.001m and22 fail. The.50×.40×.020m
plate with its bore offset.05m has exact bore diameter.200m and analytic volume
`.004-.0002*pi = .0033716814692820417 m³`. At23 segments the preview volume is
`.0033794674263388455 m³`. The independent reader checks the difference against
perimeter×requested radial error×thickness, rather than labelling the mesh exact.
Tangency and out-of-domain radii fail with the bore feature ID.

## Independent readback

```sh
node --import tsx scripts/native-cad/fixtures.ts /tmp/native-cad-fixtures
python3 scripts/native-cad/verify.py /tmp/native-cad-fixtures/fixtures.json --self-test
```

The Python standard-library reader separately integrates triangle volume,
area and centroid and checks oriented edge incidence, metric bounds and
hand-computed answers. Five wrong-unit/orientation/missing-face/scaling/radius
controls must fail. It neither imports the TS evaluator nor trusts its reported
mesh volume. Committed receipt: `docs/native-cad/2026-12-15-independent-mesh.json`.
This is independent numeric/mesh evidence, **not** a CAD receiver import.

Automated client/Worker tests run in existing CI discovery. The separate
Python command is reproducible; adding it to shared CI is coordinated with
Account A, rather than silently editing their workflow.

## Remaining integration

Preserve historical `constructCadPart` v1 and its derived cuboid indices.
Agree persistent feature/instance/digest fields with #374 before altering
stored scene/take contracts. Implement explicit owner/revision/lock checked
Apply, operation replay, history and reopening under #41. Extend the bounded
kernel for oblique outlines before claiming the full #378 domain. #389 still
needs a native assembly writer with analytic cylindrical faces, parent-local
placements, exactly one metres/Y-up→mm/Z-up conversion, and an independent
named receiving-tool receipt. No existing template receipt proves that work.
