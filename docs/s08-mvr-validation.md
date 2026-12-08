# MVR lighting handoff — S08, roadmap #2

## Verified defects and resulting behavior

Audited from main `8c9b297`. Fixture matrices always contained identity basis
vectors. The writer also recalculated fixture placement from a bar, discarding
stored moves and the hanging offset; it flattened source hierarchy, generated
new UUIDs on every export, and used the first fixture's beam angle for every
profile of the same type. These defects are corrected without rebuilding the
lighting lens. A concurrent orientation PR, #55, appeared during the audit;
it subsequently merged. This follow-up retains its aim-basis, pan/tilt and
matrix-reader helpers, and is rebased onto main `4cf5651`.

The [MVR 1.6 specification](https://www.gdtf.eu/mvr/mvr-spec/file-format-definition/)
is the applicable interchange reference (DIN SPEC 15801:2023-12). MVR is
right-handed, Z-up, with translations in millimetres; its basis vectors are
unitless. A layer's basis must remain identity. Child object matrices are local
to their container. GDTF profile model dimensions are in metres, independently
of the MVR translation unit.

Studio stores **world-space** transforms in metres, Y-up, with the viewport's
ZYX Euler convention (apply X, then Y, then Z). `parentId` organizes objects;
it does not make their stored transforms local. The export uses the basis
change `C(x,y,z)=(x,-z,y)`. Orientation is `C R C^-1`; translation is `1000 C p`.
For each nested object, first compute `inverse(parentWorld) * objectWorld`.
This preserves the source world transform after an importer composes the MVR
hierarchy. Object size is geometry, not inherited non-uniform group scaling.
The root Layer has no transform, so its required identity basis is retained.

`SceneObject.position` is authoritative. A bar reference retains its logical
`Position` link; it does not overwrite the fixture's stored transform. The
stage ground-plan symbols now use the same positions and omit hidden fixtures.
Focus targets remain separate world-space FocusPoints, with the required
Geometries container. Mounting rotation and beam aim are distinct. The follow-up reuses #55's aim
basis to emit a standard MVR Beam Alignment in the full fixture-local mounting
frame. Thus the Matrix retains stored pitch/yaw/roll while the reconstructed
beam direction reaches the world focus target. The parser checks recomposed
beam direction and orthonormal alignment vectors as well as mounting matrices.
A parallel-to-bar focus edge case is covered. The yaw-only moving-head pan/tilt
record is retained as informational root UserData, not a DMX instruction or a
substitute for the full pose. Receivers may handle Alignments/Focus differently;
verify those behaviors after profile matching in the actual application.

Default RFC UUIDv5 identities are stable across export, object reorder, rename,
position/rotation edits and channel changes. The namespace includes scene ID,
source object ID and node purpose. AUX positions, focus points and Layer IDs
are also stable. `uuid@11.1.1` is an exact, integrity-locked runtime dependency.
FixtureID/Numeric and UnitNumber use the source channel; no separate unit-number
field exists in the source schema. Patch addresses are absolute and 1-based;
the original universe/address pair is preserved.

## Profiles, malformed inputs and fidelity

The archive contains root `GeneralSceneDescription.xml` plus root GDTF archives,
each with `description.xml`. Profiles are generic first-party bodies and
synthetic 1-channel dimmer or 3-channel dimmer/pan/tilt modes. Mode names match
MVR references, but a user-supplied mode label does not turn one into a real
manufacturer mode. Profiles are split by **type and beam angle**; their stable
profile identities include the generated mode content. Generic model dimensions
are 0.3 × 0.3 × 0.4 m, not a claim about a physical product's enclosure.

The MVR file is labelled **visual_only**. Original source provenance remains
per object in UserData and is also summarized separately. Package warnings,
standalone archive warnings and the existing lens export controls state the
profile limitation. Other applications can discard UserData; provenance is
not guaranteed to survive an arbitrary external round trip.

Export rejects malformed fixture parameters, non-finite/unrepresentable
transforms, invalid XML characters, duplicate IDs, cycles/missing parents,
invalid bar references, duplicate fixture channels, overlapping generic DMX
footprints and footprints crossing a 512-slot universe boundary. Package plan
and create return a useful 400 before writing jobs for an invalid patch.
Hidden fixtures are omitted. No hardware output is sent.

Scenery, truss geometry, manufacturer photometry, calibrated RGB mixing,
protocol configuration, cues and structural/rigging certification are outside
this rig writer. Its generic profiles are not a substitute for manufacturer
profiles. No new vendor profile import system or lighting-lens implementation
is claimed. A full DIN certification is not claimed.

## Reproducible evidence

Original scene fixtures are committed in `tests/fixtures/mvr/rigs.json`:

| Rig                  | Representative coverage                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| Theatre              | FOH bridge, crossed profiles/backlight, nested grouping, two universes                                 |
| Concert              | Flown truss, compound rotations, moving-head mode at slots 510–512                                     |
| Immersive exhibition | Room grouping, signed placements and low-angle crosslight                                              |
| Architectural        | Facade/grazing fixtures, imperial display preference with canonical metre values (0.3048 m = 304.8 mm) |
| Virtual production   | Ceiling/key/practical grouping and mixed source provenance                                             |

The fixtures are original test data, not copied vendor rigs or private designs.
Across five rigs, independent checks cover 26 source objects, 15 fixtures and
15 generated profiles. TypeScript tests compare matrix conversion with
Three.js and cover principal axes, compound rotations and a near-gimbal pose.

Python **pymvr 1.0.7** reconstructs the hierarchy and matrices; **pygdtf 1.4.5**
loads each generated profile. Independent Python trigonometric world matrices
are compared with composed imported matrices (basis tolerance 1e-8,
translation tolerance 1e-4 mm). zipfile checks CRC, compression method,
root structure and unique names; ElementTree checks XML/references. Checks
also verify UUIDs, hierarchy, focus targets, DMX footprints/modes/geometry links,
beam angles, model units, local beam alignment/reconstructed aim and source provenance. The negative verifier tests
inject identity orientations, metre/mm errors and a missing empty-group
ChildList, and must detect all three.

## Empty-group schema interoperability follow-up

The architectural rig now includes a separately referenced logical lighting
position with no fixture children. Its identity, local mounting transform and
exact source provenance remain in the archive; the fixture's own parentage and
world transform are unchanged. This is a valid use of the existing distinction
between a logical Position reference and scene hierarchy.

The [published MVR 1.6 prose](https://github.com/mvrdevelopment/spec/blob/main/mvr-spec.md)
allows zero or one GroupObject ChildList. The [official tools XSD](https://github.com/mvrdevelopment/tools/blob/20bd12339c225f53b57737fa38f1b43a58c1b1ef/mvr.xsd)
at that immutable revision requires a ChildList.
Always emitting `<ChildList/>` for an empty group satisfies both representations
without fabricating children, flattening hierarchy or deleting provenance.

Before correction, the new Worker regression failed and the independent Python
reader rejected the architectural rig for its missing list. After correction,
all 31 MVR Worker cases and all five native rig readbacks passed, including the
new removal mutation. An unmodified optional xmllint 2.9.13 audit of the real
export-validation rig changed from two MVR diagnostics (Data and GroupObject)
to **Data only**; both generic GDTF profiles still pass their schema checks.
The schema SHA-256s and reproduction are recorded in
[the export validation audit](s08-export-validation.md#xml-schema-investigation-qualified-result).

Full MVR XSD validation still **fails** because that XSD disallows provider Data
content permitted by the prose. Source provenance and warnings are retained.
The schemas are not vendored and no redistribution permission is inferred.
This is a specific schema interoperability improvement, not professional
receiving-application import evidence or full DIN certification.

```sh
python3 -m venv /tmp/scenographist-mvr
/tmp/scenographist-mvr/bin/pip install --require-hashes -r scripts/mvr/requirements.txt
node --import tsx scripts/mvr/generate.ts /tmp/scenographist-mvr-rigs
/tmp/scenographist-mvr/bin/python scripts/mvr/verify.py /tmp/scenographist-mvr-rigs --self-test
npm run test:worker -- worker/test/mvr.test.ts
npm run test:e2e -- --grep 'oriented rig'
```

Parser wheels and UUID dependency are pinned; the CI `mvr-interop` job runs the
five archives and negative checks. The Chromium regression exercises the actual
stage package queue → local R2 download and the existing lens's direct download,
requiring identical XML/identities/poses. This is application pipeline evidence,
not an import into a professional lighting application.

A full-suite run also exposed second-dependent PDF metadata changing the size
between planning and queue writing. Automatic timestamp metadata is now omitted;
the visible drawing date remains. A regression verifies byte stability at
different times on the same printed date. No fabricated creation timestamp is
inserted.

## Professional import acceptance remains open

None of Vectorworks Spotlight, grandMA3, Capture, Depence, Lightwright or Blender
was installed in the available application inventory/PATH. No paid installation,
trial activation, license acceptance or console session was initiated. **Actual
application imports have not been performed.** ZIP/XML and parser success alone
are not presented as compatibility with these products.

| Product / primary documentation checked 8 Dec 2026                                                                                 | Documented route and concrete verification still needed                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Vectorworks 2027 MVR import](https://app-help.vectorworks.net/2027/eng/VW2027_Guide/Import/Importing_MVR.htm)                     | Imports GDTF resources; new devices may use their thumbnail and can be replaced by lighting-device symbols. Verify XYZ, mounting rotation, focus, layer/group structure and symbol replacement without a 180° flip.                                                   |
| [grandMA3 2.5 MVR](https://help.malighting.com/grandMA3/2.5/HTML/patch_mvr.html)                                                   | MVR import through Partial Show Read; GDTF fixture types are supported separately. Verify Fixture IDs, universe/slot footprints, generic mode mapping, orientation, groups and an update import using the same UUIDs. No cues are supplied.                           |
| [Capture 2025 manual](https://www.capture.se/Manual/en-UK/2025/FileMenu.html#my-virtual-rig-.mvr)                                  | Documents MVR 1.4+ and asks users to match types from its own library. Match the exact mode and original position; verify orientation after replacement. Its non-uniform-scale replacement limitation is why source object size is not exported as a group scale.     |
| [Depence R4 MVR](https://help.depence.com/depence-construction/mvr)                                                                | Imports fixtures/patch/positions/IDs/models but requires matching to its own fixture library and mode; it does not use GDTF as its fixture format. Verify matched mounting/beam orientation and update options. Generic profiles cannot establish this automatically. |
| [Lightwright's Capture handoff](https://www.lightwright.com/docs/user-guide/14-external-integration/05-import-mvr-to-capture.html) | Documents Capture library/profile mapping and choosing original placement, then checking XYZ/scale. Verify source ID/address schedule and mapped placement in the actual paired applications.                                                                         |

To complete the gate, import all five generated rigs into the available product
and record product/build, operating system, library/profile mappings, importer
warnings, measured XYZ and basis/orientation, focus, grouping, IDs and addresses.
Then change a fixture's position/rotation without changing its ID, export again,
and verify update/merge does not duplicate it. Include a non-square manufacturer
fixture to expose axis/roll errors that a generic cube can conceal. Preserve
both the original and imported files and screenshots as evidence. Do not mark
the product compatible until those observations pass.

## Local validation result

On refreshed main `4cf5651`, the full suite passed **496 Worker tests** and
**105 client tests**, plus type checks and production build. The full Chromium
suite passed **15 tests**, with the two optional external GLB checks skipped,
on isolated ports 49708/49709. This includes the real MVR queue/R2/direct lens
download and the merged design, units, GLB and World regressions. After the
corpus was diversified across all four fixture types, its dedicated tests and
all independent parser/negative checks passed again. Final PR CI is recorded
in the PR and roadmap issue.
