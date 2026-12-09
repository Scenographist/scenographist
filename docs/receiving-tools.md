# Receiving-tool records (#148)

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

## Tools not yet recorded

| Tool | For | Status |
| --- | --- | --- |
| Unreal Engine 5 | Engine pack (#145) | Not available in this environment: Windows/macOS or a large Linux build behind an Epic account. Needs the owner or a holder of a licensed install. |
| Godot 4 | Engine pack | Not tried. A candidate for a later row: open source, headless import is possible. |
| Vectorworks Spotlight, grandMA3 onPC, Capture, Depence | MVR/GDTF (#144) | Commercial or Windows-only; none available here. |
| BlenderDMX (open source MVR/GDTF add-on) | MVR/GDTF (#144) | Reachable but **not run**: MVR round trips are restricted to owner-approved applications, and this one has not been approved. Owner decision. |
| Revit, Archicad, BlenderBIM/Bonsai | IFC (BIM pack) | Not run. Bonsai is open source and a candidate, subject to the same approval. |
| AutoCAD, LibreCAD | DXF | Not run; Blender's importer is the only DXF receiver recorded. |
| Speckle | Revit/Rhino import (#143) | Not started. Needs the #141 entry point and a real, authorised Speckle project. |

A row is added only after a named version of the application has been run.
Records are never edited after the fact; a new date gets a new file.
