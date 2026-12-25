# Native STEP recipe port

`worker/services/export/native-step.ts` is a separate, first-party AP214
assembly writer. The historical flat template `stepFile` is unchanged. This
port takes validated native planar-v2 or analytic-v3 recipes and explicit
definition/occurrence/group identities. It has no database, scene mutation,
provider, project authorization or released-take authority.

`nativeStepBundle(input, zonedTimestamp)` returns STEP, canonical editable recipe
and a companion manifest. `nativeStepZipBundle` adds a deterministic ZIP and its
SHA-256. Its exact entries are `assembly.step`, `recipe.json`, `manifest.json`.
Recipe revision and authority are explicit: `caller-supplied-recipe-port`,
`frozenTake:false`, `authored`, `unreviewed`. Those values must not be presented
as an owner-authorized frozen scene/take. Native publication wiring awaits #374.

Each reusable part has one product definition and one solid representation.
Occurrences use NEXT_ASSEMBLY_USAGE_OCCURRENCE and parent-relative transforms;
groups remain assembly products. IDs, not duplicate human names, identify
parts and occurrences. The manifest includes feature IDs, recipe revisions,
digests, analytic properties and declared occurrence hierarchy. Reopening its
recipe restores those editable native inputs; it does not open a Studio editor.

Positions convert once from metres/Y-up to millimetres/Z-up:
`P(x,y,z)=(1000x,-1000z,1000y)`, the turn IFC, DXF and MVR also use. Orientation is the full
`P R P^-1`, with source Euler order Rz Ry Rx. Analytic bores use true CIRCLE edges
and CYLINDRICAL_SURFACE half-faces, never the display polygon. Planar profiles,
holes and blind pockets use the native connected boundary, not proxy boxes.
Coordinates and directions retain15 significant digits; the older flat
writer's number formatting remains unchanged. Non-ASCII STEP labels use the
established ASCII fallback with an explicit warning; recipe/manifest names
retain Unicode.

Refusals include invalid native features, non-metric/invalid workplanes,
missing/duplicate identities, cycles, part-as-parent, empty/disconnected
groups, unused definitions, a placed root, a zoneless timestamp and topology
above20000 vertices or32768 triangles. No silent flattening or visual-only
substitution occurs. There is no new HTTP route or migration.

## Writer 1 wrote mirror images

Until writer 2, `P` swapped Y and Z without the sign. That is a reflection: a left-hand bracket
came out right-handed. Every solid was still valid and closed, with the right volume and area, and the
readback expected the same swap, so no check noticed. No turn in a CAD application repairs it.

**Do not fabricate from an earlier STEP package** of a part that differs from its own mirror image.
Download the take again. The manifest of a corrected package has `"writer":2` and
`"axes":"X=x,Y=-z,Z=y"`; an earlier one has no `writer`. `GET /api/takes/:id/native-cad/step?writer=1`
writes the earlier geometry again, to compare with a delivered file.

The stateless `/cad-parts/step` route for V1 parts had the same fault and now negates z too. Build-sheet
STEP keeps its piece frame (across, front to back, up). Its three templates are the same left and right,
which a test checks, so none of them can come out mirrored.

## Independent readback

```sh
node --import tsx scripts/native-cad/assembly-fixture.ts test-results/cad/native
python -m pip install -r scripts/cad-validate-requirements.txt
python scripts/native-cad/verify-assembly.py test-results/cad/native --self-test --report test-results/cad/native/readback.json
```

The existing `cad-readback` CI job runs this beside both unchanged template and
custom STEP checks. The pinned OpenCascade7.9.3.1.1 reader imports actual STEP
product entities and XDE hierarchy, placements and reusable shape references.
The Python checker independently derives expected rotations and analytic
properties from the known synthetic fixture, rather than accepting exporter
properties as its oracle. ZIP CRC/content and source digests are also checked.

Observed receipt, of writer 1: [independent-step.json](native-cad/2026-12-15-independent-step.json).
The rig has three solids using two actual XDE part definitions. Two occurrences
share the human name Panel. The nested translation is exactly(250,-1500,750)mm;
its rotated group and both mixed rotations pass component tolerance1e-12.
The offset bore is200mm and includes its internal area. Repeated panel volume
is3371681.469282mm³ and area385734.517543mm². Base volume18000000mm³,
area540000mm². World centroids pass1e-5mm; volume/area tolerances are0.001mm³/mm².

Supplemental imported solids verify a connected notched/opened/pocketed panel
at0.178m³/4.45m² and an analytic240mm cylinder in an oblique workplane. Wrong
units, swapped nested axes, flattened hierarchy and a changed recipe digest
are all refused. Each geometry mutant receives an updated checksum, so those
controls exercise the independent geometry/hierarchy checks, not just hashing.

This is numeric parser evidence. FreeCAD/other named desktop receiver import,
visual inspection, C1 frozen scene/take binding, native Studio Apply/editing and
fabrication review remain separate acceptance. No FreeCAD executable or app
was found in PATH or the checked local Applications locations. Historical
FreeCAD template receipts do not validate this new assembly. Track actual
application imports under #148; do not infer them from this parser result.
