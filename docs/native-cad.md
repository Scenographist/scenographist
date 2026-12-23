# Native planar and analytic CAD evaluators

These are free, bounded, Scenographist-owned **evaluators with an owner-scoped free preview API** for #378/#382.
They do not modify scenes, charge credits, call a provider, replace CAD v1 or
claim a reviewed fabrication result. The existing v1 preview/STEP endpoints are unchanged. An additive
`POST /api/scenes/:id/cad-parts/native-preview` accepts `{spec: ...}` for
version2/3, checks ownership and the existing128KiB body cap, then returns
geometry plus zero-credit/zero-provider-call/unapplied execution metadata.
It neither creates jobs nor changes the scene. `POST /api/scenes/:id/cad-parts/native-glb` evaluates the same spec and returns
an ephemeral display GLB with separate recipe and mesh SHA-256 headers. Both
responses are private/no-store. The flat STEP writer remains
unavailable for the new native shapes. Preview → persisted Apply/replay/undo and #374
admission/publication remain integration work under #41.

## Supported domain

`shared/native-cad/planar.ts` accepts explicit version2/metres, unique feature
IDs, integer revision, explicit geometric tolerance, an orthonormal workplane,
a closed straight-edge outer loop, disjoint through-openings, extrusion and
non-overlapping blind pockets from the positive extrusion face. Input winding
is normalized. Open/self-intersecting profiles, touches,
unsupported overlaps and pockets reaching the back face are refused by name.
Triangular, concave, oblique and rotated sketches are supported; curve records
are refused by this planar input and use the separate analytic evaluator.

A bounded first-party visible-bridge/ear-clipping algorithm triangulates the
planar faces around disjoint openings/pockets. Exterior walls and pocket
floors join the caps through shared vertices and half-edge twins. Bridges
introduce no new boundary points. There are no coincident interior faces or
disconnected cuboid solids.
Both an explicit manifold check and connected-shell check run before returning.
Logical feature IDs survive parameter changes; `derived-face:*` indices are
only derived boundary bookkeeping, never durable feature identity.

Limits:65 points/closed loop,8 holes,8 pockets,512 triangulation vertices
including bridges,8million predicate checks per cap,32,768 boundary faces; coordinates/dimensions bounded by schema. The supplied
workplane must have unit orthogonal basis vectors. Its normal is their cross
product; coordinates are mapped exactly once. Tolerance is explicit from
1e-9m to1mm; it never snaps or changes authored dimensions.

The 2×1×.1m panel has a .5×.2 corner notch, a .3×.2 through-opening and a
.4×.3×.05 blind pocket. Volume is .178m³, area4.45m². Its connected shell has
28 vertices/56 triangles, two oppositely oriented incident triangles per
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
hand-computed answers. Six wrong-unit/orientation/missing-face/scaling/radius/rotation
controls must fail. It neither imports the TS evaluator nor trusts its reported
mesh volume. The four cases include a33degree rotated panel and an oblique
trapezoid with independently hand-computed centroid and area. Committed receipt: `docs/native-cad/2026-12-15-independent-mesh.json`.
This is independent numeric/mesh evidence, **not** a CAD receiver import.

Automated client/Worker tests run in existing CI discovery. The separate
Python command is reproducible; adding it to shared CI is coordinated with
Account A, rather than silently editing their workflow.

## Remaining integration

Preserve historical `constructCadPart` v1 and its derived cuboid indices.
Agree persistent feature/instance/digest fields with #374 before altering
stored scene/take contracts. Implement explicit owner/revision/lock checked
Apply, operation replay, history and reopening under #41. #389 still
needs a native assembly writer with analytic cylindrical faces, parent-local
placements, exactly one metres/Y-up→mm/Z-up conversion, and an independent
named receiving-tool receipt. No existing template receipt proves that work.

## Actual Studio preview pipeline

The GLB writer groups triangles by stable logical feature ID, exports normals,
UVs and material slots, and keeps feature-local origins to limit Float32 loss.
The declared display bound includes quantization and analytic chord error;
unrepresentable precision is refused rather than increasing the source tolerance.
Khronos Validator and Three.js independently read its output. These ephemeral
bytes have no release/admission receipt. Ordinary private upload deliberately
remains `visual only` in the existing scene pipeline.

`tests/e2e/native-cad-preview.spec.ts` exercises the real local owner API, private
R2 upload/readback with byte hashes, asynchronous Studio asset attachment,
measured renderer triangle increase, Inspector editing, reopening and an invalid
preview preserving the exact scene. It proves the uploaded preview path, not
native recipe Apply or a digest-pinned published take. No paid provider is used.
