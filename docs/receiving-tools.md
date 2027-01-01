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

5. What must arrive is fixed in the checker, not read off what arrived
   (#481, #482):
   - **Imports.** `EXPECTED_IMPORTS` lists the six imports of a run, one per
     tool version, source file and format (Blender 4.0.2: `scene.glb`,
     `collision.glb`, `layout.dxf`; Blender 5.3.1: `scene.glb`,
     `collision.glb`, `scene.usda`). A readback that is missing, repeated,
     unlisted or unreadable fails, by name (`missing import: Blender 4.0.2 dxf
     layout.dxf has no readback`).
   - **Meshes.** A glTF readback must hold exactly one mesh per expected id:
     every drawn object for `scene.glb` and every collider for
     `collision.glb` (the rule of `shared/lens/games/collision.ts`, taken
     from the scene document). For the reference scene the counts are pinned
     at nine and five. Ids are counted before any lookup is built, so a
     repeated id fails (`duplicate visible id`), as does a collider that is
     absent (`missing collider`), unexpected or unnamed. Visible meshes must
     carry the `id` custom property, colliders the `objectId` property.
     Conflicting identities fail. The imported glTF boxes must have 12 faces
     and the wedges 8, even when their corner coordinates all match.
   - **Ramps.** A ramp's collider must be the writer's wedge
     (`worker/services/export/collision.ts`): six corners, no height at local
     −Z and full height at local +Z, turned and moved into world space like
     any other corner. The same six corners mirrored fail as `reversed ramp`;
     a box or a five-corner mesh fails as `ramp shape`.
   - **Layers and layout.** A DXF readback must hold exactly one mesh per
     provenance layer (`duplicate layer`, `unexpected layer`), and a USD
     readback no layout mesh beyond the drawn objects (`unexpected layout
     mesh`).
   - **Scene.** The counts are pinned by scene id, so a run on a scene
     without a pin fails as `unpinned scene`.
   - **Malformed readbacks.** A readback that parses but lacks a field the
     check reads is a failed row (`malformed readback`), not a traceback; the
     record is still written with the other rows.
   Every failure is a `FAIL` line and an entry in the record (`imports.problems`
   or the row's `problems`); `result` is `passed` or `failed`.

`run.sh` does not stop at a failed import. The other readbacks and
`record.json` are still written, the record names the import that is missing,
and the run exits 1; the job's upload step then keeps those partial files.
It first removes its own earlier output (`blender4-*.json`, `blender5-*.json`,
`record.json`) from the out directory, so a reused directory cannot lend an
old readback to an import that fails now.

The checker has its own tests, `python3 -I scripts/receiving/test_check_blender.py`,
which need no Blender. They run it on **synthetic** readbacks
(`scripts/receiving/fixtures/blender/`): the JSON shape `blender_readback.py`
dumps, emulated by `scripts/receiving/blender-synthetic-readbacks.ts` from the
files the production contributors write (glTF node transforms, DXF 3DFACEs,
USD layout cubes), never from the scene document. They are not receiver
evidence: the saved readbacks of CI #859 that #481 names could not be
fetched where this was written, so the first `receiving-blender` run on real
Blender is the proof of these rules on real data. Each is marked `synthetic`, and the checker copies that mark into
any record made from them. The tests cover the six originals passing, the
three built-in negative controls, and one altered input per fault: a missing
import, a duplicated import, a missing collider, a duplicated visible id, a
reversed ramp, a 10 mm shift, and a ramp turned about all three axes. CI runs
them in `receiving-blender` before the receiver run, after checking that the
committed fixtures still match the writers (`--check`).

To import the compound-rotated test ramp into Blender, export its source scene
and GLB with `npx tsx scripts/receiving/blender-synthetic-readbacks.ts --rotated-ramp-input <out dir>`.
Run `blender_readback.py` on that GLB, then compare the returned row against
that scene with `check_blender.check(scene, readback)`. This additional fixture
has one slab and one ramp rotated 10°, 40°, and −5° about X, Y, and Z.

`bash scripts/receiving/run.sh <export-fixtures> <out>` runs all of this. The
CI job `receiving-blender` runs it on `ubuntu-24.04` and uploads the readbacks
and `record.json`. The artifact holds only evidence:
- run.sh's readbacks and `record.json`;
- BlenderDMX's MVR inputs, readbacks, per-rig logs and `blenderdmx.json`;
- a `manifest.json` with each file's size and SHA-256, the commit and run that
  produced it (`run`: sha, ref, job, run id and URL; on a pull request `sha` is
  GitHub's test merge, so the PR head and base are named too), and the
  add-on's tag, commit and archive hash.

The BlenderDMX clone, add-on archive and Blender user directory stay on the
runner, because they are rebuilt from the pinned commit. Absolute runner paths
in the staged logs and records are replaced by `<receiving>`, `<checkout>` and
`<home>`; the manifest lists the files rewritten.

The job checks the staged files against the manifest before upload, and the
follow-on job `receiving-blender-artifact` reads the artifact back and checks
it again: `python scripts/receiving/stage_evidence.py verify <unzipped artifact>`.
`verify` refuses:
- a missing, extra or changed file;
- a listed path outside the allowlist, or one that leaves the directory;
- an allowlist or contract that differs from the script's;
- a home or temp directory path left in a `.json` or `.log` file;
- under GitHub Actions, a manifest that does not name this run's commit, run
  id and PR head. Its log line reads `run: sha …, head …, run … (matches this
  run)`. Outside Actions, `"run": null` is accepted; a manifest with no `run`
  field at all is refused.

`python scripts/receiving/stage_evidence.py self-test` runs each refusal on
synthetic files.

The scene contains the #140 three-object fixture:

- the dimensioned deck (8 × 4 × 0.4 m, oak);
- a rotated object: the flat, at 20°/−35°/15° compound;
- a rotated lighting bar: LX1, at 15° yaw, with two fixtures;
- a generated mesh, the chair and its copy, which must stay a visual-only proxy.

It also has a ramp, a camera and a hidden member.

## Records

Checks of walls, planar CAD, exchange files, units and receipts across all readers, with Unity and Unreal test steps, are in [Geometry and file-exchange checks](geometry-qualification.md) (23 December 2026).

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

**Pinned Python inputs.** `receiving-blender` installs
`scripts/receiving/requirements.lock`, and `publication-readback` installs
`scripts/receiving/publication.lock`, both with `pip install --require-hashes`.
They lock `bpy` 5.3.1, `pygltflib` 1.16.5 and every dependency (numpy, cython,
requests and the rest), with hashes for every published file of each version.
A changed or substituted wheel then fails the install instead of reaching the
receiver. The versions are those CI resolved on 10 December. The `.txt` files
are the inputs; the first line of each lock gives the `uv pip compile` command
that regenerates it.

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

### 2026-12-10: FreeCAD 1.1.3, build-sheet STEP ([`receiving/2026-12-10-step-freecad.json`](receiving/2026-12-10-step-freecad.json))

**This is a receiver run.** FreeCAD was approved by the owner on #148 on 10
December, for local, file-only use. It was run headless through `FreeCADCmd`,
with `Import.insert` into a new document and the **default import
preferences**. No preference is stored: the `Mod/Import`, `Mod/Import/hSTEP`
and `Mod/Part/STEP` groups are empty, and the unit schema is Standard (mm, kg,
s, °).

**Install.** conda-forge `freecad 1.1.3 py311h1922e53_0` (OCCT 7.9.3, Python
3.11.18), installed with micromamba 2.10.0. The commands are under the checklist
below.

**Files.** These are the bytes the build-sheet route served
(`scripts/receiving/run_step_templates.sh`, the drop that matches
[`2026-12-10-step-templates-repeat-changes.json`](receiving/2026-12-10-step-templates-repeat-changes.json)).
There are three pieces (platform, stair with landing, stepped platform), each
after take A, again with no edit, after take B and after take C: 12 files.

**Expectation.** `check_step_templates.authored_parts()`, which is authored
from the scene object and never read from a file. FreeCAD's solid features are
compared with it in document order, to 0.001 mm and by volume.

| Tool and version | Files | Geometry (0.001 mm) | Came across | Did not come across |
| --- | --- | --- | --- | --- |
| FreeCAD 1.1.3 (OCCT 7.9.3), default import | 12 build-sheet STEP files (takes A, A again, B, C) | **12/12** | Every part as its own valid solid (`Part::Feature`, 6 faces), in authored order. Millimetres with no rescaling, Z up, identity placement. Step rise and tread, deck and frame heights, and overall extents all exact. | **Part names.** `Deck`, `Frame`, `Step 1`…`Top deck` are not shown. Each solid is labelled with the piece name plus a counter (`platform`, `platform001`, …), and the containing `App::Part` gets the next counter (`platform002`), not the piece name. |

**Where the names are lost: the file to receiver boundary, below FreeCAD.**
- **What the file holds.** It names each part only on its
  `MANIFOLD_SOLID_BREP`. It has a single `PRODUCT` per piece, with no assembly
  and no styled or named items.
- **The kernel layer.** OpenCascade's document reader (`STEPCAFControl_Reader`,
  name mode on) gives one compound named after the product, with no sub-shape
  names. Setting `read.stepcaf.subshapes.name` to 1 does not change this.
- **FreeCAD.** It builds its labels from that document, so it never receives
  the names.
- **Not a writer error.** The plain kernel reader does read the brep names (see
  the file-validity row below).
- **For the writer owner.** Whether part names should reach receivers like
  this one, for example one `PRODUCT` per part in an assembly, is the writer
  owner's decision. Nothing was changed here.

**Controls.** Each is compared with the stated expectation in
`check_step_freecad.py`.

| Control | Kind | FreeCAD shows |
| --- | --- | --- |
| Take B platform (wider) and stair (deeper) against take A | real output | differs: platform X ±1250 not ±1200 mm; Top deck Y to 3300 not 3000 mm |
| Take C stair (riser 0.24 m) and stepped platform (1.2 m) against take B | real output | differs: 6 solids not 7, Step 1 Z 240 not 200 mm; Top deck Z 1200 not 1000 mm |
| Take B stepped and take C platform (unchanged) against the previous take | real output | same |
| Length unit changed to centimetre in the file | file mutation | every part 10× larger: caught |
| Stepped platform's Step 2 1 mm taller | file mutation | Step 2 Z 401 mm: caught |
| `Step 2` renamed to `Step 9`; `Deck` and `Frame` names swapped | file mutation | **not visible**: geometry identical and names not shown, as expected from the finding above. The kernel check catches both (file-validity row below). |

**Rerun:** `python scripts/receiving/check_step_freecad.py <out>/buildsheet-step.json <dir> --freecadcmd "<prefix> freecadcmd" --expect docs/receiving/2026-12-10-step-freecad.json`
- `<out>/buildsheet-step.json` is written by `run_step_templates.sh <out>`.
- `scripts/receiving/freecad_step_import.py` runs inside FreeCADCmd.
- The check exits 1 on a geometry difference, an unexpected control result, or
  drift from the record.

**2026-12-10 replay: provenance and failure handling**

Files:
- record: [`receiving/2026-12-10-step-freecad-replay.json`](receiving/2026-12-10-step-freecad-replay.json)
- raw dump: [`…-replay-dump.json`](receiving/2026-12-10-step-freecad-replay-dump.json)
- log: [`…-replay.log`](receiving/2026-12-10-step-freecad-replay.log)

This was a fresh FreeCADCmd run of the same installed FreeCAD, on main
`961a9e9` merged in. Nothing was downloaded. The route's STEP DATA sections
are byte-identical to the first run, and the run matches
[`2026-12-10-step-freecad.json`](receiving/2026-12-10-step-freecad.json).

What the run records:
- **Versions.** The log banner `FreeCAD 1.1.3, Libs: 1.1.3R20260725` agrees with
  `FreeCAD.Version()`, build `20260725`, commit `145529fe…`, and the check
  refuses a disagreement.
- **OpenCascade build.** conda-forge `occt 7.9.3 novtk_hb176d5c_103`, read from
  the environment's `conda-meta`. The SHA-256 of the loaded `libTKernel` and
  `libTKDESTEP` is also recorded. This is not the cadquery-ocp wheel the
  kernel-only check uses: same version, different binary.
- **Preferences.** The `Mod/Import`, `Mod/Import/hSTEP` and `Mod/Part/STEP`
  groups are empty in `user.cfg`, so FreeCAD's built-in defaults applied.
  Headless, `Import.insert(file, doc)` has no options argument and shows no
  dialog. GUI-only effects are listed in the record as not observed: colours,
  tree nesting, the STEP options dialog and display modes.
- **Inputs.** Every input file's SHA-256 is recorded, as written and as
  FreeCAD read it. That covers 12 route files and 7 file mutations, each with
  its take, piece and source. The record's `rawDumpSha256` is the SHA-256 of
  the committed dump.
- **Geometry, by a second route.** `derive()` uses the template rules, not
  part names:
  - overall size, separately from the origin;
  - stair: 6 steps, rise 200 and tread 300 mm, run 1800 mm;
  - stepped platform: levels 200, 400 and 600 mm, top 1000 mm.

  All 12 files match.
  - **Residual.** Bounds 0.000 mm and volume 0.000 mm³ in all 12.
  - **Unit scale.** Taken from one known edge, the first solid's width edge
    (for example 2400.000 mm for the platform deck): 1.0 in all 12.
  - **Axis order.** The platform's overall size distinguishes every axis
    order. The stair (width = height) and the stepped platform (width = depth)
    do not at that level; their per-part boxes do (Step 1 is 1200 × 300 ×
    200 mm).
- **Geometry and names are separate fields.** Geometry is `ok`; names are
  `lost`.

**Defect fixed in the runner.** FreeCADCmd exits 0 even when its script
raises. The first checker accepted an earlier run's `freecad-dump.json` when
the import command wrote nothing (shown with `--freecadcmd true`: exit 0).
The runner now:
- deletes old output first;
- passes a nonce that the dump must echo;
- writes the dump atomically, with `"complete": true` last;
- exits non-zero from the import script on any error.

**`--self-test`** (16 cases) refuses each of these, on in-memory copies of
the run's dump:
- a missing file entry;
- a duplicate file entry or object row;
- swapped file names;
- a wrong input digest;
- a missing tool version or log banner;
- no solids with exit 0;
- an unreadable dimension;
- values in metres;
- a partial report, or another run's nonce;
- a part 1.1 µm off.

It accepts a part exactly 1 µm off, the tolerance; this case found a
floating-point edge and is why the margin is 1 nm. It also refuses a stale
dump after a run that writes nothing, and confirms that no evidence row comes
from a mutated file. None of these synthetic cases is written to the record;
only their outcomes are.

**Re-check without FreeCAD:** `python scripts/receiving/check_step_freecad.py <out>/buildsheet-step.json <dir> --from-dump docs/receiving/2026-12-10-step-freecad-replay-dump.json --log docs/receiving/2026-12-10-step-freecad-replay.log --self-test --expect docs/receiving/2026-12-10-step-freecad-replay.json`
re-runs the comparison, not the import.

### 2026-12-12: Godot 4.7.2, walkthrough edge cases (#377) ([`receiving/2026-12-12-godot-edges.json`](receiving/2026-12-12-godot-edges.json))

This is the same receiver, binary digest and command as 2026-12-11, on main `1c9712e`. Only the fixture, readback and checker changed; no writer changed. Two runs from clean directories gave byte-identical records.

| Case | Result |
| --- | --- |
| Hosted door from behind | Blocked at z −4.400, 0.3 m from the wall face at −4.1. From the front it stops at −3.599, so openings still do not cut colliders from either side. |
| Jamb of the 1 m gap | A path overlapping the jamb by 0.1 m stops at x −2.599. A path 0.05 m clear passes to x −4.5. |
| Dropped from 1 m | Settles at y 0.000 on the floor, `is_on_floor()` true, never above the start. |
| Ramp | Never rises above 0.601 (landing 0.6). |
| Second instance of a shared mesh, turned 45° | Has its own convex body, and its hull matches its own rotation within 5 mm. On the render side it shares one Godot mesh with the other posts. |
| Non-uniform scale (2.5 × 0.25 × 0.4 m beam, turned 20°) | Hull corners match the scaled, rotated unit box within 5 mm. |
| Render visibility | All 13 walkthrough render nodes are visible after import. |

Not measured:
- **LOD count.** `meshes/generate_lods=true` is the default, but 4.7.2 exposes no per-surface LOD count to GDScript.
- **Textures.** The engine `scene.glb` carries no images.

Materials stay embedded (`materials/extract=0`).

The checker now also rejects a walk through the jamb it overlaps, a drop that sinks through the floor, and a hidden render node. That makes twelve broken inputs.

`run_godot.sh` now prints "not run … This is not a pass" and exits 2 in two cases: when `GODOT` names no binary (it used to exit 127 with no message) and when the binary is another version. An output path containing spaces gives the same record.

`run_gdtf_modes.sh` and `run_blenderdmx.sh` follow the same rule (#475): exit 2 and
"not run … This is not a pass" when Python cannot import `bpy` or BlenderDMX cannot
be fetched. A BlenderDMX checkout at the wrong commit is a failure (exit 1). The first
hosted run of the weekly schedule passed both jobs on 22 December 2026
([run 51051830675](https://github.com/Scenographist/scenographist/actions/runs/51051830675)).

### 2026-12-11: Godot 4.7.2, engine pack collision (#377) ([`receiving/2026-12-11-godot.json`](receiving/2026-12-11-godot.json))

Godot 4.7.2 is the official Linux x86_64 build, run headless with default import settings (`nodes/use_name_suffixes=true`).
- Download: SHA-512 `9aa00f7a…ed54c65`, the full digest is in the JSON.
- Command: `GODOT=<binary> bash scripts/receiving/run_godot.sh <out>`.
- This is a local run: no CI job runs it.

**Before the fix (main `1da5aae`).** The default import turns every `UCX_` collider into a plain `MeshInstance3D`.
- Contract scene: 0 bodies and 0 shapes for its 5 colliders.
- Walkthrough level: 0 for its 10.
- A capsule dropped on the level falls through the floor.

**After the fix.** A Godot package names each collider `<id>-convcolonly`. Unreal and Unity keep `UCX_<id>`, and their packages are byte-identical to main.

| File | Result |
| --- | --- |
| Contract `engine/collision.glb` | 5 `StaticBody3D`, each with one convex `CollisionShape3D`. Body names are the manifest node minus the hint. `objectId` is in each body's metadata. Hull vertices are the file's unit box or six-vertex wedge under the node transform, within 5 mm (the flat is rotated on all three axes). No render mesh is kept. |
| Walkthrough `engine/collision.glb` | 10 bodies. Two IDs that sanitize alike (`post-a`, `post_a`) get `post_a` and `post_a_2`. The door opening gets no body. |
| Contract and walkthrough `engine/scene.glb` (render) | One `MeshInstance3D` per manifest object, each with its id in metadata. `materialId` comes across on the node and on the material (oak, steel). Instances of one glTF mesh share one Godot mesh. Godot renames some nodes: `Chair, "café"` becomes `Chair, _café_`, and duplicate labels get `2`. Those renames are recorded in the JSON as losses; the id still identifies each node. |
| Walk: 0.3 × 1.8 m capsule, 1.5 m/s, `move_and_slide` | Climbs the 0.6 m ramp onto the landing, ending at y 0.601. Stops at the solid wall at x 2.599 (face less radius). Passes the 1 m gap to x −4.5. Never falls. |

The checker also rejects nine broken inputs:
- zero shapes (the pre-fix import);
- a renamed body;
- a shape moved 5 cm;
- another Godot version;
- a render material without its `materialId`;
- shared meshes imported as copies;
- a falling walk;
- a walk through the solid wall;
- a package file whose digest differs from `plan.json`.

If no readback exists, the record says "not run" and the checker exits 2. That is never a pass. Two runs gave byte-identical records.

**Findings, not fixed here**
- **A door hosted in one wall does not open the collider.** The walk stops 0.3 m before the wall. Openings do not cut colliders (`shared/lens/games/collision.ts`). A fix needs several colliders per object, or a concave mesh that Unreal's convex `UCX_` cannot take. Either way the manifest's one-node-per-object contract changes, so it needs an owner decision. The gap in this level is two wall pieces and a header.
- **Godot also reads hints in render labels.** `engine/scene.glb` names are user labels, and Godot acts on hints in them:
  - `Ramp-col` gains a body, and every other box sharing that mesh gains one too.
  - `Landing_noimp` disappears.
  - `$navmesh`, `-rigid` and `-occ` change the node type.
  - Hints are matched after stripping trailing digits and spaces.
  
  A fix renames labels in the file, which needs an owner decision. The default fixtures have no such label.
- **Duplicate labels.** Duplicate render labels import as `Post` and `Post2`; the id in extras still identifies each one. In the Unreal package, `post-a` and `post_a` both become `UCX_post_a`. That is unchanged and needs an Unreal receiver to judge.

**Not covered.**
- Unity and Unreal receivers.
- The A1 full-fidelity manifest (#374): on 11 December it is a specification only. The render identity above is the current engine `scene.glb`, whose layout is boxes only (the ramp renders as a box).
- LOD files.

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
scene, so they are not part of this fixture. They are covered in the next section.

**2026-12-10 rerun: spatial structure added** ([`receiving/2026-12-10-ifc-file-validity.json`](receiving/2026-12-10-ifc-file-validity.json)).
On main `d7f2ef0` the 2026-12-09 record reproduces: same IFC SHA-256, same
GlobalIds, and the schedule map's GlobalIds match all four rows. The record
had checked storey-relative placement, but not the spatial relationships. The
check now reads them:
- `IfcRelAggregates`: project > site > building > storey.
- `IfcRelContainedInSpatialStructure`: all 9 products are contained exactly
  once in the storey; the hidden object is in none.
- New file control: the deck removed from the containment relationship is
  caught at the file stage.

Still parser/kernel validity only.

**Conditions still open for a real IFC row.** On 10 December the owner
approved Bonsai, at a pinned version, for local, file-only runs on `bpy` 5.3.1
(#148). Still needed:
1. **Reach Bonsai.** Its sources, `extensions.blender.org` and the
   IfcOpenShell GitHub releases, are refused by this environment's network
   policy. Bonsai is not on conda-forge. The PyPI package named `bonsai` is an
   unrelated LDAP library, not this one. Either allow one of those hosts, or run
   the procedure above on a machine that has Bonsai.
2. **Pin the release.** Name the Bonsai release for Blender 5.3.
3. **Run it.** The receiver reads the exact file named above, by its SHA-256,
   and its readback goes through steps 4 to 6 of the procedure above.

**Run sheet, 10 December** ([`receiving/bonsai-run-sheet.md`](receiving/bonsai-run-sheet.md), values in [`bonsai-run-sheet.json`](receiving/bonsai-run-sheet.json)).
`python scripts/receiving/ifc_run_sheet.py <fx>/contracts <ifc>/bim/scene.ifc <sheet.md> --json <sheet.json>`
writes the expected values for the file above (SHA-256 `92102703…5898`, scene
`validation-reference` revision 7). It leaves every receiver column as
`unknown`.

How the expected values were checked:
- **A second derivation.** Each product's `IfcLocalPlacement` chain and its
  rectangle extrusion are composed with plain maths: entities only, with no
  geometry kernel and no code from `check_ifc.py`. The result is compared with
  the scene.
- **The rotated object, `flat`.** Its parent is `deck`, but transforms are
  world-space and the parent is only a `SourceParentId` property. Its placement
  is storey-relative, through one level.
  - World centre: (−3, 1.5, 1.9) m, Z-up, within 6e-13 m.
  - Axis: the rotated local up, (−0.4327, −0.2802, 0.8569).
  - RefDirection: the rotated local X, (0.7912, −0.5736, 0.2120).
  - The opposite Euler order, and positions read as centimetres, are both
    refused.
- **Units.** Metre, square metre, cubic metre and radian, with no prefix.
- **Must stay absent.** `hidden`, and the generated chair's own mesh. The
  chair and its copy appear only as 8-vertex box proxies named `… (visual
  only)`.
- **Measurements only a Bonsai run can give.** The labels Bonsai shows,
  including the chair name with a comma, quotes, `é` and a carriage return.
  Whether proxies read as visual-only. Placement after any false-origin
  offset. Unit scale. Outliner nesting.

This is not receiver evidence.

A frozen take's IFC retrieved through the stored archive route has not been
read. That route belongs to S02.

### 2026-12-10: STEP build-sheet templates, OpenCascade 7.9.3.1.1 ([`receiving/2026-12-10-step-templates.json`](receiving/2026-12-10-step-templates.json))

**Parser/kernel validity only. Not a receiver record.** The FreeCAD receiver
run on the same route bytes is recorded under **Records** (2026-12-10:
FreeCAD 1.1.3). No approved Blender build was run on STEP.

**Why.** The existing `cad-readback` job (`scripts/check-cad-step.py`) reads
STEP that `scripts/export-validation/templates.ts` writes by calling the
template and writer directly. It checks whole-file volume, overall size and
bounds, and its dimension control changes only the expectation. It did not
cover:
- the bytes the build-sheet route serves for a scene object;
- per-part identity (the named solids);
- a changed dimension in real output.

**Source.** `worker/receiver/buildsheet-step.step-drop.ts` runs in the local
workers pool with `vitest.step-receiver.config.ts`. That config is separate
from the publication drops, so S06's `publication-readback` job is unchanged.
- It adds a platform, a stair with landing and a stepped platform to a
  synthetic scene. Their sizes and params are the authored
  `template-cases.json` cases. The platform is yawed 30° and the stair −90°.
- It adds a generated (visual-only) platform and a plain box.
- It freezes take A and downloads `GET …/build-sheet.step` and the sheet JSON
  for each object.
- It then resizes the platform to 2.5 m wide and the stair to 3.3 m deep,
  freezes take B, and downloads again.

The build sheet reads the **live** scene. A take only names itself in the
STEP header; the sheet does not read the take's snapshot.

**Method** (`bash scripts/receiving/run_step_templates.sh <out> --expect docs/receiving/2026-12-10-step-templates.json`,
using the `cad-validate-requirements.txt` environment):
- **Expectation.** Each part is authored from the object's size and params,
  in piece-local millimetres:
  - X is across the width, centred.
  - Y runs from the front (0) to the back.
  - Z is up from 0.
  - Platform: "Deck" on top, "Frame" below.
  - Stair and stepped platform: "Step i" spans Y [(i−1)·tread, i·tread] and Z [0, i·rise]; then "Top deck".
- **Stage 1, sheet.** The route's JSON primitives are compared with the authored parts.
- **Stage 2, STEP.** OpenCascade reads the declared unit. For every
  `MANIFOLD_SOLID_BREP` it reads the name, valid B-rep, 6 faces, bounds and
  signed volume, and compares them with the authored part of the same name to
  0.001 mm.
- **Byte reuse.** The route's DATA section is compared byte for byte with the
  existing `cad-readback` fixture's.

| Piece (scene pose) | Parts read back, in order | Units | Sheet | STEP | Receiver |
| --- | --- | --- | --- | --- | --- |
| platform 2.4 × 1.2 × 0.4 m (yaw 30°) | Deck 2400 × 1200 × 100 at Z 300–400; Frame 2400 × 1200 × 300 | millimetre | ok | ok | not run |
| stair 1.2 × 3 × 1.2 m (yaw −90°) | Step 1–6, 300 mm treads, Z 200…1200 rising toward +Y; Top deck Y 1800–3000 | millimetre | ok | ok | not run |
| stepped platform 2 × 2 × 1 m | Step 1–3, 400 mm treads, Z 200…600; Top deck Y 1200–2000, full height | millimetre | ok | ok | not run |

- **Orientation.** The output is piece-local. The scene's yaw and position are
  not in the file, so the front of every piece is at Y = 0 and its steps rise
  toward +Y.
- **Byte reuse.** All three route DATA sections are byte-identical to
  `platform.step`, `stair-landing.step` and `stepped-landing.step` from
  `templates.ts`. So the existing `cad-readback` result applies to the route's
  bytes too. Only the header differs: it carries the take, the unchecked
  dimensions and the time.
- **Not served.** The generated platform's sheet is `blocked`, with STEP 409
  ("visual only… A workshop cannot build from it"). The box is `unavailable`,
  with STEP 409. No STEP bytes are returned for either.

**Negative controls (all caught)**

| Control | Kind | Caught at |
| --- | --- | --- |
| Take B platform (2.5 m wide) against take A's parts | changed dimension, real route output | sheet, then STEP: Deck and Frame 2500 not 2400 mm, and their volumes |
| Take B stair (3.3 m deep) against take A's parts | changed dimension, real route output | sheet, then STEP: Top deck Y 1800–3300 not 1800–3000 |
| Take B stepped platform (unchanged), and take B against its own scene | real output | passes, as it should |
| Expectation in metres; expectation with Y and Z unswapped | expectation | sheet, all three pieces |
| `SI_UNIT(.CENTI.,.METRE.)` | file mutation | STEP: declared unit and 10× bounds |
| `Step 2` renamed `Step 9` | file mutation | STEP: part identity (stair and stepped) |
| Step 2's top raised 1 mm | file mutation | STEP: Step 2 Z 0–401 and its volume |

`--expect` fails if the first difference, the DATA SHA-256 or a part name
changes. Dropping one part from a copy of the record is caught.

**2026-12-10 addition: identity, repeat export and changed rise and height** ([`receiving/2026-12-10-step-templates-repeat-changes.json`](receiving/2026-12-10-step-templates-repeat-changes.json)).
The drop now adds three things; take A is unchanged, and the run still
matches the record above:
- it records the download's `Content-Disposition`;
- it downloads every piece a second time with no edit and no new take;
- it adds take C: the stair's riser goes from 0.2 to 0.24 m, and the stepped
  platform from 1.0 to 1.2 m high (moved up 0.1 m so it stays on the floor).

The record also names the runtime: Node 22.23.5, workerd 1.20260815.1,
`@cloudflare/vitest-pool-workers` 0.22.0 and vitest 4.1.12.
- **Identity.** In every case the download is `<piece name>-build-sheet.step`,
  the header's `FILE_NAME` is `<piece name>.step`, and `PRODUCT` is the piece
  name. The scene object id is **not** written anywhere in the file, so a piece
  is identified by its name.
- **Repeat export.** The DATA sections are identical. The header is identical
  except for `FILE_NAME` and its time. The download names, units and part names
  are the same.
- **Measured** (take A, OpenCascade):
  - platform 2400 × 1200 × 400 mm;
  - stair: 6 steps, rise 200 mm, tread 300 mm, 1200 × 3000 × 1200 mm;
  - stepped platform: 3 steps, rise 200 mm, tread 400 mm, height 1000 mm,
    base 2000 × 2000 mm.

| Control | Kind | Result |
| --- | --- | --- |
| Take C stair (riser 0.24 m) | changed rise, real route output | 5 steps, Step 1 Z 0–240 mm, tread 300 mm. Passes against its own scene; against take B, caught at the sheet stage, then at STEP: 5 steps not 6, Step 1 240 not 200 mm |
| Take C stepped platform (1.2 m high) | changed height, real route output | Top deck Z 0–1200 mm, base unchanged. Passes against its own scene; against take B, caught at the sheet stage, then at STEP: 1200 not 1000 mm, and its volume |
| Take C platform (unchanged from B) | real output | passes against take B, as it should |
| Deck and Frame names swapped in the file | wrong part association | STEP: names in the wrong order, each part's bounds and volume wrong |

### Checklist for a STEP receiver (once approved): FreeCAD

FreeCAD is the named candidate. It is open source (LGPL), it opens STEP
headless through `FreeCADCmd`, and it involves no licence acceptance or paid
use. It reads STEP through OpenCascade, the same kernel as above, so it adds
the application layer, not an independent kernel. That layer is its document
objects, labels, unit preferences and placement.

**Approval and availability, 10 December.**
- **Approved.** The owner approved FreeCAD, at a pinned version, for local,
  file-only runs (#148).
- **Ubuntu.** Ubuntu 24.04 has no `freecad` package.
- **AppImage.** The official AppImage is on GitHub releases, which this
  environment's proxy refuses.
- **conda-forge.** This is the channel FreeCAD's own bundles are built from,
  and it is reachable. It has FreeCAD 1.1.3, for example
  `freecad-1.1.3-py311h1922e53_0.conda`, and micromamba 2.10.0
  (`micromamba-2.10.0-0.tar.bz2`, SHA-256 `9a979762…d07b`).
- **Installed and run.** Installed later on 10 December with the user's OK,
  using the commands below. The run is recorded under **Records** (2026-12-10:
  FreeCAD 1.1.3).

**Install commands** (run once the install is allowed, from an empty directory):
```bash
curl -sSfL -o micromamba.tar.bz2 https://conda.anaconda.org/conda-forge/linux-64/micromamba-2.10.0-0.tar.bz2
echo "9a97976244929bbae28fb1fae504e74a3e7e6d1932870e3a03321f01b7fbd07b  micromamba.tar.bz2" | sha256sum -c
tar -xjf micromamba.tar.bz2 bin/micromamba
./bin/micromamba create -y -r ./mamba -n freecad -c conda-forge --override-channels "freecad=1.1.3=py311*" python=3.11
./bin/micromamba run -r ./mamba -n freecad freecadcmd --version
```

**Then:**
1. `bash scripts/receiving/run_step_templates.sh <out> --expect docs/receiving/2026-12-10-step-templates.json`. Exit 0 confirms the bytes. Each piece's STEP is in `<out>/buildsheet-step.json` (`takes.A.<piece>.step`). Write each piece to `<out>/<piece>.step`, and record its DATA SHA-256 against the record above.
2. Record `freecadcmd --version`, the conda build string (`micromamba list -n freecad freecad occt`), and the OpenCascade version FreeCAD reports.
3. For each piece, run `FreeCADCmd` with a script that:
   - does `import FreeCAD, Import`, then `doc = FreeCAD.newDocument()`, then `Import.insert("<piece>.step", doc.Name)` with default import preferences, and records those preferences;
   - dumps, for each object in `doc.Objects` that has a `Shape`: `Label`, `TypeId`, `Shape.BoundBox` (mm), `Shape.Volume`, the number of `Shape.Solids` and `Placement`, plus the document's unit schema.
4. Compare with the authored parts in `check_step_templates.py` (`authored_parts()`) to 0.001 mm. Record per part:
   - whether FreeCAD kept the part as a separate object;
   - whether its label equals the solid name (`Deck`, `Step 2`, `Top deck` and so on);
   - whether a mm unit and Z up were applied without rescaling;
   - and the first stage that differs: sheet, STEP or receiver.
5. Repeat with take B's and take C's files. The resized platform, the deeper stair, the higher-rise stair and the taller stepped platform must each fail against the previous take's parts. The unit and riser file mutations must also fail when FreeCAD opens them. (The Deck/Frame swap and the rename were expected to fail too. In the 10 December run they did not, because FreeCAD shows no solid names; see the record.)
6. Commit a new dated record under `docs/receiving/` and a row under **Records**.

## STEP and IFC coverage and acceptance (10 December)

Which receiving claims exist, and on what evidence.

| Case | STEP (build sheet) | IFC (contract scene) |
| --- | --- | --- |
| Dimensioned objects | Platform, stair, stepped platform: **FreeCAD 1.1.3 receiver**, 12/12, 0.000 mm residual | Deck 8 × 4 × 0.4 m and ramp: parser/kernel only (IfcOpenShell 0.9.0.post1) |
| Rotated object | Not applicable. The build sheet is piece-local; the scene pose is not written by design. | `flat` (20°/−35°/15°): parser/kernel and the run-sheet derivation only |
| Generated mesh | The route refuses it (`409`, `blocked`): **absent by design, not an import failure** | Written as a box proxy named `(visual only)`; its mesh is absent by design. Not read by a receiver. |
| Hidden object | n/a | Omitted from the file by design (`hidden`) |
| Not carried by the format as written | Part names (they reach the file but not FreeCAD); the scene object id; the scene pose; materials | No BIM classification (every product is `IfcBuildingElementProxy`); lights, fixtures and the camera are box proxies; `parentId` only as `SourceParentId` |
| Re-export or round trip | **None.** FreeCAD import only; no file was written back or re-read. | None |

**Acceptance by tool.** "Pass" means a named version of a real receiving
application, run on the date shown. Parser and kernel checks are never a
receiver pass.

| Tool | Format | Status | Date and version | Missing real run |
| --- | --- | --- | --- | --- |
| FreeCAD | STEP (build sheet) | **Geometry: pass. Part names: not carried.** | 2026-12-10, FreeCAD 1.1.3 (OCCT 7.9.3, conda-forge `py311h1922e53_0`), first run and replay | GUI import (colours, options dialog); any re-export |
| Bonsai | IFC | **Not run.** Approved 10 December, but not reachable here. | none | The whole run. Needs `extensions.blender.org` (or IfcOpenShell releases) allowed and a named release for Blender 5.3. Run sheet ready. |
| OpenCascade (cadquery-ocp 7.9.3.1.1) | STEP | Kernel only: never a receiver pass | 2026-12-10 | n/a |
| IfcOpenShell 0.9.0.post1 | IFC | Parser/kernel only: never a receiver pass | 2026-12-09 and 2026-12-10 | n/a |
| Revit, Archicad, Vectorworks | IFC | Not run | none | Approval and a licensed install |
| Godot | engine pack collision | **Fixture pass, local** (collision import and walk) | 2026-12-11, Godot 4.7.2 official, headless | A CI job; the A1 (#374) full-fidelity package; owner acceptance |
| LibreCAD | DXF | Not run | none | Approval and an install |

The Blender and BlenderDMX rows above belong to S06's records and are not
repeated here.

## Tools not yet recorded

| Tool | For | Status |
| --- | --- | --- |
| Unreal Engine 5 | Engine pack (#145) | Not available in this environment: Windows/macOS or a large Linux build behind an Epic account. Needs the owner or a holder of a licensed install. |
| Vectorworks Spotlight, grandMA3 onPC, Capture, Depence | MVR/GDTF (#144) | Commercial or Windows-only; none available here. |
| Revit, Archicad, BlenderBIM/Bonsai | IFC (BIM pack) | Bonsai was approved on 10 December for local, file-only runs on `bpy` 5.3.1, but is not reachable: `extensions.blender.org` and GitHub releases are refused by the network policy. Revit and Archicad are not available. Parser-level file validity and the procedure are under "File validity only". |
| AutoCAD, LibreCAD | DXF | Not run; Blender's importer is the only DXF receiver recorded. |
| Speckle | Revit/Rhino import (#143) | Not run. The import is built and switched off; it needs a real, authorised Speckle project. The steps are in `docs/speckle-import.md`. |

A row is added only after a named version of the application has been run.
Records are never edited after the fact; a new date gets a new file.
