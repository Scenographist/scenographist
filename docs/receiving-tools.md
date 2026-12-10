# Receiving-tool records (#148, #144)

A package that parses is not a package that imports. This file records what
named versions of real receiving applications did with the actual handoff
files: what came across correctly, and what did not. Parser-level checks are
in `docs/s08-export-validation.md`; nothing here is marked passed on file
validity alone.

## How a record is made

1. `scripts/export-fixtures.ts` writes the actual contributor output for S08's
   ten-object export scene (`contracts/`), together with the source scene
   document it was written from (`contracts/scene-snapshot.json`).
2. `scripts/receiving/blender_readback.py` runs inside Blender. It imports one
   file with the importer's **default options** (what File > Import gives a
   designer) into an empty scene. It then dumps every object's world-space
   vertices, materials and custom properties, and the Blender version and
   build.
3. `scripts/receiving/check_blender.py` computes each drawn object's eight box
   corners from the source scene: size, rotation as degrees about X, then Y,
   then Z (`docs/scene-foundation.md`), and position. It maps them from scene
   Y-up metres to Blender Z-up metres as `(x, −z, y)` and compares them with
   the read-back vertices to within **1 mm**. One vertex comparison covers
   position, size, rotation, axis and unit together. The expectation comes
   from the scene document, never from a writer.
4. Negative controls (`--self-test`) corrupt the expectation in three ways:
   the opposite Euler order, centimetres read as metres, and Y-up left
   unmapped. Every row must reject all three. The Euler-order control exists
   because the first draft of this check used XYZ and the compound-rotated
   flat was then off by 0.547 m in every format.

`bash scripts/receiving/run.sh <export-fixtures> <out>` runs all of this. The
CI job `receiving-blender` runs it on `ubuntu-24.04` and uploads the readbacks
and `record.json`.

The scene contains the #140 three-object fixture:

- the dimensioned deck (8 × 4 × 0.4 m, oak);
- a rotated object: the flat, at 20°/−35°/15° compound;
- a rotated lighting bar: LX1, at 15° yaw, with two fixtures;
- a generated mesh, the chair and its copy, which must stay a visual-only proxy.

It also has a ramp, a camera and a hidden member.

## Records

### 2026-12-09: Blender ([`receiving/2026-12-09-blender.json`](receiving/2026-12-09-blender.json))

| Tool and version | File | Geometry (1 mm) | Came across | Did not come across |
| --- | --- | --- | --- | --- |
| Blender 4.0.2, Ubuntu 24.04 package | `engine/scene.glb` | all 9 objects match, worst 1 µm | object ids (node extras become custom properties), provenance, asset path, materials by name (oak, steel), metres and Z-up | duplicate source names: the second "Chair" becomes `Chair….001`; the id property still tells them apart |
| Blender 5.3.1, official `bpy` build `6dba84d904e6` | `engine/scene.glb` | all 9 match, worst 1 µm | same as 4.0.2 | same as 4.0.2 |
| Blender 4.0.2 and 5.3.1 | `engine/collision.glb` | all 5 colliders match; the ramp is a true six-vertex wedge | `UCX_` names, objectId, shape | (no materials, by design) |
| Blender 5.3.1 | `previs/scene.usda` (root plus four sublayers) | all 6 layout boxes, both fixture lights and the camera are in place, worst 1 µm; cm→m and Y-up→Z-up applied | prim names as ids, camera object, two light objects | `scenographist:*` attributes; materials (the layout has displayColor only); asset prims arrive as empties, because the GLB path is a custom attribute and not a USD reference; layout `chair` is renamed `chair.001` because it clashes with the `Assets/chair` empty |
| Blender 4.0.2 | `stage/layout.dxf` | both layers' faces match, worst 1 µm | provenance as layers `EXACT` and `VISUAL_ONLY`, metres | per-object identity: the importer merges each layer's 3DFACEs into one mesh |

**Not available in this record**

- **USD in Blender 4.0.2.** Ubuntu's package is built without USD; `wm.usd_import` does not exist.
- **DXF in Blender 5.3.1.** The DXF importer is no longer bundled since 4.2; it is an extension.

**What the record does not cover**

- No Blender **export** back to Scenographist: this is one-way.
- No visual or material appearance check.
- The generated meshes themselves: `models/*.glb` are copies of stored files, covered by the Studio decoder tests (#5, #52, #124).

### 2026-12-09: BlenderDMX, MVR/GDTF for #144 ([`receiving/2026-12-09-blenderdmx.json`](receiving/2026-12-09-blenderdmx.json))

The owner approved BlenderDMX as the #144 receiver on 9 December.

**Receiver:** BlenderDMX 2.3.2, at its release commit `0928495a`, running in the official Blender 5.3.1 `bpy` build `6dba84d904e6`. BlenderDMX needs Blender 4.2 or later, so Ubuntu's 4.0.2 cannot run it. The extension is installed into a throwaway Blender user directory. The run sends no DMX, Art-Net or network output.

**Fixture:** the #144 oriented rigs. These are all five rigs in `tests/fixtures/mvr/rigs.json`: theatre, concert, immersive, architectural and virtual production, with three fixtures each.
- `scripts/receiving/mvr-fixtures.ts` writes each rig with `rigMvr`, exactly as the Stage package writes `stage/rig.mvr`.
- Each rig is also written **flat**: the same world-space objects with their parent links removed. This separates BlenderDMX's handling of nested groups from everything else.

**Method** (`scripts/receiving/run_blenderdmx.sh`):
- `blenderdmx_readback.py` creates a new show, as the import dialog does. It then runs BlenderDMX's own staged MVR importer with the dialog's default options and dumps every fixture.
- `check_blenderdmx.py` takes every expectation from the scene document and the documented MVR contract (`docs/s08-mvr-validation.md`):
  - position `C·p`, where C maps (x, y, z) to (x, −z, y);
  - orientation `C·R·C⁻¹`, where R = Rz·Ry·Rx;
  - the focus at `C·focus`;
  - the source patch, channel and name.
- **Self-check.** Composing the file's own MVR matrices per the spec must reproduce the scene. It does, to within nanometres, so the mismatches below are not writer defects. A 1 cm error in a scene is caught.
- **Focus link.** A focus target counts only if BlenderDMX linked it to the MVR FocusPoint, which its `Target ID` shows. A default target that happens to sit at the focus is recorded as **lost**. Five nested fixtures whose focus is at the origin would otherwise have passed by coincidence.
- **Negative controls.** The opposite Euler order, centimetres and unmapped Y-up must each be rejected by every pose that passed.
- **Drift.** CI compares every row's status with this record, so a change in either direction fails until a new dated record is committed.

**Tolerances:** 1 mm and 0.1°.

| Attribute | Nested (as exported today) | Flat |
| --- | --- | --- |
| Identity (MVR UUID) | 15/15 kept | 15/15 kept |
| Name | 15/15 kept as BlenderDMX's fixture name | 15/15 |
| Fixture id (channel) | 15/15 | 15/15 |
| Patch (universe.address) | 15/15, including universe 2 and the 3-channel footprint at 510 | 15/15 |
| GDTF profile and DMX mode | 15/15; no fallback profile or mode was substituted | 15/15 |
| **Position** | **0/15**: 3.0 to 11.2 m out | 15/15, worst under 1 µm |
| **Focus target** | **0/15**: FocusPoint not linked | 15/15 |
| **Beam aimed at the focus** | **0/15**: 18.7° to 173.6° out | 15/15, worst 0.00001° |
| Mounting orientation | 0/15 | 4/15: the moving heads match exactly; the 11 static fixtures are re-aimed by design (see below) |
| Source provenance (UserData) | lost | lost |

**What happened, with the cause in BlenderDMX 2.3.2's source:**
1. **Nested groups are not composed.**
   - Scenographist nests each fixture in its group's ChildList, as MVR intends: the parent rig, then the `bar` group. Each child's matrix is local to its container.
   - BlenderDMX places a fixture with its own matrix only (`mvr.py`, `add_mvr_fixture`: `get_matrix(fixture, mscale)`). It places group empties the same way, and then parents them with keep-transform.
   - So every nested fixture lands at its local transform, as if that were world space. The readback matches that local translation to within 0.5 µm. Every rig is nested, because each has a rotated parent box.
2. **Focus points are looked up only in the fixture's own ChildList** (`mvr.py`, lines 458–461). Scenographist writes the FocusPoints at layer level. A nested fixture therefore gets a default target at the origin, and its beam aims there.
3. **Static fixtures are re-aimed.** For profiles, washes and fresnels, BlenderDMX drives the body with a Track To constraint at the focus target. It drops the mounting rotation the file sends; the beam still reaches the focus. Moving heads keep the mounting rotation exactly, and BlenderDMX aims the head with a Locked Track constraint. This is BlenderDMX's model, not a file defect, but a rotated static fixture's body orientation does not survive.
4. **Provenance is discarded.** The UserData provenance is discarded, as the file's own warning says receivers may do. In Blender, the fixture objects and collections are renamed from the GDTF (for example `Generic_Profile 0001`). The MVR name is kept as BlenderDMX's fixture name.

**Measurements** (`scripts/receiving/measure_blenderdmx.py`, record [`receiving/2026-12-09-blenderdmx-measurement.json`](receiving/2026-12-09-blenderdmx-measurement.json)). This reads the same MVR files and readbacks as the run above and changes none of its expectations. It compares three stages for each fixture: the scene pose, the MVR file's matrices composed parent by parent (the writer), and BlenderDMX's returned world matrix (the receiver).
- **Units.** The receiver's setting and the observed distance are recorded separately.
  - The setting: BlenderDMX's importer multiplies MVR millimetres by `MVR_UNIT_SCALE = 0.001` (`mvr.py`, line 42) with an identity import scale (line 1256), and Blender's `scale_length` is 1.0.
  - The observation: 17 pairs of fixtures on the same bar and under the same parent, nested and flat. Returned distance over scene distance is 1.000000 in every pair, so one MVR millimetre lands as one returned millimetre.
  - The bar offsets differ by 2 m or 4 m. The scene distances are 2.0616 m and 4.1231 m because the fixtures also step 0.5 m in depth.
  - Pairs split across parents are skipped: their distance measures the dropped group transform, not units.
- **Writer.** The composed file matches the scene for all 30 fixtures, to within 1e-8 m and 1e-4°. No discrepancy starts in the writer.
- **Nested position, 15/15: the receiver.** The returned position equals the fixture's *local* MVR translation, to within 1 mm, in every case. The cause is in `mvr.py`, lines 518–531: each GroupObject empty's `matrix_world` is set to its own local matrix, then parented with a `matrix_parent_inverse` that cancels the parent. The 4 nested moving heads' orientations also equal their local matrix.
- **Orientation of static fixtures, 11 nested and 11 flat: the receiver's Track To.** It replaces the mounting rotation by design. On nested files this also stacks on the dropped group transform.
- **Flat:** position 15/15 and moving-head orientation 4/15 match the file.
- **To rerun:** after `run_blenderdmx.sh <work>`, run `python scripts/receiving/measure_blenderdmx.py <work>/mvr <work>/readback <out.json> --source <work>/blender-dmx --record docs/receiving/2026-12-09-blenderdmx.json --expect docs/receiving/2026-12-09-blenderdmx-measurement.json`. It exits 1 on a writer error, a unit ratio other than 1, a disagreement with the dated record, or a changed category.
- **Dated record.** Every position and mounting-orientation error in the dated record above is reproduced here to 1e-5, from the same pinned run.

**For #144:** the files as exported today do **not** place fixtures correctly in BlenderDMX 2.3.2. The same rigs written flat come across correctly in every attribute except a static fixture's mounting rotation. Two options, both for the owner to decide:
- a flat (unnested) MVR option for receivers like this one;
- a report to BlenderDMX about nested GroupObject transforms and focus lookup.

## File validity only (not receiver records)

These rows come from a parser or geometry kernel, not from a receiving
application. Under #148 they are **never** a pass for any receiver. They show
where the file stands before a receiver reads it, so a later receiver run can
say where a difference first appears.

### 2026-12-09: IFC, contract scene, IfcOpenShell 0.9.0.post1 ([`receiving/2026-12-09-ifc-file-validity.json`](receiving/2026-12-09-ifc-file-validity.json))

**Why.** `scripts/export-fixtures.ts` writes the BIM pack's `bim/schedule.csv`
and `bim/schedule-map.json` for the contract scene, but not `bim/scene.ifc`.
The schedule map names IFC GlobalIds for a file that no check had read. The IFC
corpus in `docs/s08-ifc-geometry.md` is a separate parametric scene. It does
not contain the #140 deck, compound-rotated flat, lighting bar or generated chair.

**Fixture.** `scripts/receiving/ifc-fixture.ts` runs the production `ifc`
contributor's `plan` and `write` on the frozen `contracts/scene-snapshot.json`,
the same scene as the Blender record. It writes `bim/scene.ifc` (SHA-256
`92102703…5898`, deterministic) and the planned fidelity. The data is synthetic
only: no provider call and no storage.

**Method** (`bash scripts/receiving/run_ifc.sh <out> --expect docs/receiving/2026-12-09-ifc-file-validity.json`,
using the export-parsers Python environment):
- The expectation comes only from the scene and the scene contract. This covers
  size, rotation as Rz·Ry·Rx, position, Y-up to Z-up as `(x, −z, y)`, and the ramp
  rising along +depth (`shared/scene.ts`). No writer helper is imported.
- The check compares by **stage**:
  1. **Writer.** The IFC entities as written, read without the kernel: placement origin and axes, extrusion profile and depth, labels, units, GlobalIds against the shipped schedule map, and the package plan's fidelity.
  2. **Kernel.** IfcOpenShell's world-coordinate tessellation, vertex for vertex against the expected corners (1 mm), plus the volume.
  3. **Receiver.** Not run.

  The first stage that differs is recorded for each object.

| Object | Category | Writer | Kernel | Receiver |
| --- | --- | --- | --- | --- |
| deck 8 × 4 × 0.4 m | authored box | ok | ok, 8 vertices, 12.8 m³, worst 0 m | not run |
| flat 20°/−35°/15° | authored box | ok | ok, worst 1.8e-12 m | not run |
| ramp (`wedge`) | authored profile | ok | ok, 6 vertices, 6.0 m³ | not run |
| chair, chair-copy | **proxy: generated**: `(visual only)` name, `bounding-box proxy`, `SourceAsset` kept | ok | ok, 0.225 m³ | not run |
| LX1, Profile 1, Mover 2, Camera A | **proxy: unsupported kind**: `bounding-box proxy` with an `unsupported … geometry` notice; the name is not marked visual only, because source provenance is exact | ok | ok | not run |
| hidden | **omitted** (not visible) | ok: not written | – | – |

- **File.** IFC4, 0 schema/EXPRESS errors, metres with no prefix, radians, and the storey placement is the identity (world Z up). The schedule map's GlobalIds equal the products'. The planned fidelity of `bim/scene.ifc` is `visual_only`, so the generated chair is not presented as exact at file or package level.
- **First difference: none** up to and including the kernel.

**Negative controls**, each rejected at the named stage:

| Control | Stage that rejects it |
| --- | --- |
| Expectation in the opposite Euler order | writer, at the flat (the only compound rotation) |
| Expectation in centimetres | writer, all 9 objects |
| Expectation with Y-up left unmapped | writer, all 9 objects |
| File: the chair relabelled as authored and exact | writer |
| File: the ramp's high edge moved to the back | writer |
| File: length unit with a CENTI prefix | file |
| File: second generated chair removed | file: 2 EXPRESS errors, and the schedule map points at a missing GlobalId |
| Plan: fidelity claimed `exact` | file |

`--expect` fails on any change of category or first difference, of the file
result, or of the IFC hash; a forced change of the chair's category is caught.

**Not shown by this record.** It does not show whether a BIM or CAD application:
- imports the file;
- keeps the property sets, the `(visual only)` names or the organizational groups;
- applies the metre unit and Z up as written;
- or treats a `bounding-box proxy` differently from an authored body.

It is not wired into CI: S08's `export-parsers` job runs the parser suite, and
`ci.yml` is also changed by #278.

### Procedure for an IFC receiver (once approved)

The first candidate is **Bonsai** (the IFC add-on for Blender, formerly
BlenderBIM). It runs inside the Blender 5.3.1 `bpy` build that is already
approved, so it needs no new host. It still needs an owner approval and a
named version, like every receiver.
1. Write the same file: `node --import tsx scripts/export-fixtures.ts <fx>`, then `node --import tsx scripts/receiving/ifc-fixture.ts <fx>/contracts <ifc>`. Confirm that the SHA-256 is `92102703a5b606044144b7ee3821e982a36ddf87926d06f8b767f902e47d5898`, or record the new hash.
2. Install the named Bonsai release into a throwaway Blender user directory, as `install_blenderdmx.py` does for BlenderDMX. Record the Blender version and build, and Bonsai's version and commit.
3. In a new file, use **File > Open IFC Project** (`bpy.ops.bim.load_project(filepath=…)`) with default options. Record those options.
4. For every object that has an `IfcBuildingElementProxy` GlobalId, dump:
   - the world vertices;
   - the IFC class and GlobalId that Bonsai links to it;
   - its name;
   - `Pset_ScenographistProvenance` as Bonsai shows it;
   - material and group membership;
   - and the scene's unit settings.
5. Compare these with the scene expectation in `check_ifc.py` (`expected()`, `category()`) to 1 mm, keyed by GlobalId. Record per object:
   - whether the receiver kept the category: generated proxy, unsupported-kind proxy or authored;
   - whether the `(visual only)` name and the notice survive;
   - and the first stage that differs (writer, kernel or receiver).
6. Run the same three expectation controls and the file controls against the receiver's readback. Every control must be rejected.
7. Commit a new dated record under `docs/receiving/` and a row under **Records**, never in this file-validity section.

For STEP, the build-sheet files are piece-local templates, not the contract
scene, so they are not part of this fixture. Their OpenCascade evidence is in
`docs/s08-export-validation.md`. A STEP receiver, for example FreeCAD, needs
the same approval and a named version.

## Tools not yet recorded

| Tool | For | Status |
| --- | --- | --- |
| Unreal Engine 5 | Engine pack (#145) | Not available in this environment: Windows/macOS or a large Linux build behind an Epic account. Needs the owner or a holder of a licensed install. |
| Godot 4 | Engine pack | Not tried. A candidate for a later row: open source, headless import is possible. |
| Vectorworks Spotlight, grandMA3 onPC, Capture, Depence | MVR/GDTF (#144) | Commercial or Windows-only; none available here. |
| Revit, Archicad, BlenderBIM/Bonsai | IFC (BIM pack) | Not run. Bonsai is open source and a candidate, subject to the same approval. Parser-level file validity for the contract scene and a receiver procedure are under "File validity only". |
| AutoCAD, LibreCAD | DXF | Not run; Blender's importer is the only DXF receiver recorded. |
| Speckle | Revit/Rhino import (#143) | Not started. Needs the #141 entry point and a real, authorised Speckle project. |

A row is added only after a named version of the application has been run.
Records are never edited after the fact; a new date gets a new file.
