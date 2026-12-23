# Fabrication fit checks

The owner-scoped `POST /api/scenes/:id/cad-parts/fabrication-check` accepts a supported native CAD recipe and an explicit millimetre inspection record. It uses evaluated solid volume for mass. Appearance is independent of density. A result distinguishes nominal stock fit from a worst-case bound, shows whether a specified minimum connection gap is guaranteed, and reports turn and tool access independently. Missing inputs stay visible. Physical verification remains pending.

This check covers one rectangular stock envelope and one conservative centred full-rotation envelope. Grain and allowed rotations constrain placement. The allowance applies at both edges of each cut dimension. The turn test uses the diagonal of the packed footprint, and the fastener check compares nominated clear tool diameter and approach depth. Workshop paths, joints and load performance require their own evidence.

The 3,000 × 500 mm component failed on the 2,440 × 1,220 mm sheet, despite its smaller area. The 0.60 mm nominal gap had bounds 0–1.20 mm and failed the 0.20 mm guaranteed minimum. The turn and tool both produced independent holds. [Analytical fixture receipt](native-cad/fabrication-analytical-fit.json)

## FreeCAD readback

FreeCAD 26.3 build `bdfd04f951df2520c80ef7229a83e37b1d89d4a2` ran through its bundled Python on macOS ARM64. Its STEP importer opened the assembly root and two occurrences. The analytic occurrence volumes were 196,858.407346 mm³ each and the receiver found cylindrical surfaces of diameter 20 mm. The faceted control reopened at 196,894.171459 mm³ each with planar bore walls. The importer retained the group and displayed repeated labels as `Plate` and `Plate001`. Stable identities stay in the accompanying manifest. [FreeCAD release](https://github.com/FreeCAD/FreeCAD/releases/tag/26.3) · [Readback receipt](native-cad/fabrication-freecad-readback.json)

Generate the synthetic plates with `node --import tsx scripts/native-cad/fabrication-fixture.ts <out>`. Run `scripts/native-cad/read-fabrication-freecad.py <out>` with FreeCAD's bundled Python and the application's library directory in `PYTHONPATH`. The script asserts dimensions, volumes, hierarchy, digests and analytic versus faceted surfaces. The tabletop trial, second-person assembly, field access and workshop sign-off remain pending.

With the optional rig fixture supplied, the same receiver also verified the nested `Rotated group`, its local pose, three occurrences and 200 mm analytic bore surfaces. The nested occurrence reopened at [250, 1500, 750] mm in its parent frame. Generate the rig with `node --import tsx scripts/native-cad/assembly-fixture.ts <rig-out>` and pass that directory after the plate output directory to the readback script.

A separate local read with cadquery-ocp 7.9.3.1.1 through STEPCAF/XDE matched independently calculated volume, total surface area and centroids. The reader refused the deliberate wrong-unit, swapped-parent-axis, flattened-hierarchy and recipe-digest controls. It also read the supplemental notched panel and oblique cylinder. The test-only CAD reader ran through `python scripts/native-cad/verify-assembly.py <rig-out> --self-test --report <receipt>`. [OCP fixture receipt](native-cad/fabrication-ocp-rig-readback.json)

A separate read opened the actual ZIP downloaded in the Studio frozen-take browser test. Pass the downloaded ZIP as the third positional argument after the plate and rig directories. FreeCAD opened both analytic occurrences at 196,858.407346 mm³ each, found their 20 mm cylinders and preserved their 300 mm spacing. The receipt stores the archive, STEP and snapshot digests, synthetic scene revision 3 and source feature IDs.

## Fit check in Studio

Select a saved CAD part in Advanced Studio and open **Fit check** in the Inspector (#571). The part's size comes from its CAD recipe. The operator enters the sheet, and optionally tolerances, joint, turning space, tool access and density. The panel calls the endpoint above, so the rules are the same.

- The result names the first conflict in working order: sheet, joint, route in, fastener. Every other conflict stays listed.
- Each group is labelled Measured, Assumed or Missing. Anything assumed or missing reads **Verify on site**. **Fits on paper** needs every group measured.
- A half-filled group is an error, so it cannot drop out of the check unnoticed.
- A recipe that makes several pieces is refused, because their shared box is not one part.
- **Print checklist** prints expected sizes with blank columns for a second operator. It states that the physical result is pending.

Nothing is written to the scene. Entries are kept in the browser tab only and are lost when it closes. The joint, route and tool are described in words; only the sheet is drawn. No physical part has been measured with this checklist.
