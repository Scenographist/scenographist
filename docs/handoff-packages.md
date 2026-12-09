# Handoff packages (#20)

Packages are planned from a scene, frozen into `export_packages.snapshot`, and
written by the queue consumer one file per message to R2 under
`users/{userId}/exports/{packageId}/`. Every file is labelled `exact` or
`visual only`: a file is `exact` only if every object drawn in it is exact.
Generated objects are always drawn as nominal bounding-box proxies in CAD/BIM files; their
meshes are never written into IFC or DXF. No export calls a provider or a
Workers AI model, creates a generation job, or spends credits.

## API

| Route | Purpose |
| --- | --- |
| `POST /api/scenes/:id/exports/plan` `{kind, options}` | The exact file tree, sizes, fidelity, warnings and target badges. Writes nothing. |
| `POST /api/scenes/:id/exports` | 202 `{id}`. Inserts the package and one `export_files` row per planned file, sends one queue message per file and a final message. `RL_GENERATION`. |
| `GET /api/exports/:id` | Status (queued, running, succeeded, failed, cancelled), error, and each file with its status and download URL. |
| `GET /api/exports/:id/files/*` | Streams one written file. Owner only; any other account gets 404. |
| `POST /api/exports/:id/cancel` | Cancels a queued or running package (#160). Owner only (404 otherwise); 409 once it has succeeded or failed; repeating it is harmless. |
| `GET /api/exports/:id/archive` | One store-only ZIP of a succeeded package's written files, paths unchanged, streamed from R2 one file at a time with a Content-Length (#160). Owner only (404 otherwise); 409 before the package succeeds; 413 past ZIP32 limits; 422 for an entry name that could escape the unzip folder (`..`, `\`, absolute). Per-file delivery stays. |

`kind` is `previs`, `stage`, `engine` or `bim`; `options.target` (`ue5`,
`unity6`, `godot4`) applies to the Engine pack. `options.takeId` exports a
take's stored snapshot (#10) instead of the live scene; a take of another
scene or another account is 404. Each dialog shows a
"Copy as curl" command for the create request, options included.

### Per-pack options (#160)

Every option is optional; leaving it out keeps the package exactly as before
(same files, same bytes, stored `options` unchanged). The dialog re-plans when
one changes and sends only the options that are set.

| Option | Packs | Values | Effect |
| --- | --- | --- | --- |
| `blockout` | all | `boxes` (default), `omit` | `omit` leaves blockout objects (and their children) out of every file, the manifest and the warnings. |
| `visualOnly` | all | `proxies` (default), `omit` | `proxies` is today's behaviour: measured boxes plus copied meshes, all visual only. `omit` leaves out every visual-only or generated object. |
| `textureSize` | engine | `512`, `1024`, `2048`, `4096` | Recorded as `textureMaxPx` in `engine/manifest.json` for the importer, with a plan warning: textures stay embedded at source size (no texture writer runs in a Worker). |
| `lods` | engine | `lod0`, `lod0-2` (default every saved LOD) | `lod0` writes no LOD files; `lod0-2` writes LOD1 and LOD2. The manifest lists what is written. |
| `collision` | engine | `false` (default written) | Leaves `engine/collision.glb` out; the manifest's `collision` entries are null. |
| `planScale` | stage, previs | `20`, `25`, `50`, `100`, `200` | Scale of the ground plan and section (default 1:50) or camera plan (default 1:100). |
| `paper` | stage, previs | `A4` to `A0` | Smallest sheet for those drawings; a drawing that does not fit is drawn on the next sheet that does, with a plan warning naming it. |
| `mvrHierarchy` | stage | `nested` (default), `flat` | Structure of `stage/rig.mvr`. `flat` writes every fixture, position and group at the layer root with its world matrix, so each FocusPoint is a sibling of its fixture; poses, UUIDs and patch are unchanged. For receivers that do not compose nested group transforms, such as BlenderDMX 2.3.2 (#144, `docs/receiving-tools.md`). The plan warns when it is set. The lighting lens has the same choice as **Rig MVR (flat)**. |

Options are applied to the frozen snapshot both when planning and when each
file is written (`worker/services/export/options.ts`). They can only remove
objects, so no file becomes more exact; copied meshes (`models`, FBX, USDZ,
LODs) are always visual only whatever a writer reports.

### Cancelled (#160)

Cancelling records `cancelled_at` (migration `0015_export_cancel.sql`; apply
it before deploying this build) and keeps `status` as `failed`, so the status
CHECK is unchanged; the API reports `cancelled`. Unwritten files are marked
`Cancelled before it was written.` and read `cancelled`. The consumer skips
every message of a cancelled package, refuses to start a file once the package
is cancelled, and deletes an object whose write finished after the cancel.
Files written earlier stay downloadable. A cancelled package does not move the
scene to Handed off. In step 3 the dialog offers Cancel export while the
package runs, then Back (same pack and options) or Export again. The cancel
is announced once, as a status note, not as an error alert.

### File names and Download ZIP (#160)

Copied-mesh paths (`models/`, `engine/lods/`, `previs/world/`) are built from
object ids through `fileStem` (`worker/services/export/paths.ts`). An ordinary
id is used unchanged; an id holding `/`, `\`, a control character or one of
`<>:"|?*%#` (or that is `.`/`..`) has those characters replaced with `_` and an
8-hex hash of the full id appended, so no path can climb out of the folder a
ZIP is unpacked into. The ZIP writer also refuses any unsafe entry name.
Download ZIP is a button: it requests the archive first and shows a refusal
(413, 404 for a file no longer stored, 422) as an alert with Retry ZIP; once
accepted it hands the URL to the browser so the download streams.

## Queue

Export messages share the generation queue with `kind: "export"`. Bodies
without `kind` are generation messages and run unchanged; dress (#9) owns the
eventual union and adapter dispatch. A writer failure is deterministic, so the
file is marked failed at once; when every file has finished the package is
settled as succeeded, or failed with a message naming each failed file. The
final message retries while files are pending, and the last file message also
settles the package, so the final message running out of retries is harmless.
Failures never touch `generation_jobs`. No second queue was needed (see spike).

## Pack contents and target status

Only `Built in` targets appear in a file tree; every other badge carries its
reason. The table is `worker/services/export/targets.ts`.

| Pack | Target | Status | Files | Fidelity |
| --- | --- | --- | --- | --- |
| Previs | USD scene (shared writer, #15) | Built in | `previs/scene.usda` (root, sublayers the others), `previs/layout.usda`, `previs/assets.usda` when a generated object exists | each layer states its mark in `customLayerData.scenographistProvenance`; the manifest uses the same mark |
| Previs | Generated meshes | Built in | `models/{objectId}.glb` (copied from the object's stored GLB) | visual only |
| Previs | Cameras and lights layers | Built in | `previs/cameras.usda` (`writeCamerasUsda`: the #15 camera prims under `/Scene/Cameras`, so a reference to the root's default prim keeps them) when cameras exist; `previs/lights.usda` (fixtures as `SphereLight` + `ShapingAPI`, aimed at focus) when fixtures exist | cameras: every visible object; lights: the fixtures |
| Previs | Shot list PDF | Built in | `previs/shot-list.pdf` (`shotListPdf`, #15) when shots exist | every visible object |
| Previs | Camera plan PDF | Built in | `previs/plan.pdf` (`filmPlanPdf`, #15) | every visible object |
| Previs | World plate (PLY/SPZ) | Built in | `previs/world/{objectId}.{ply,spz}`, copied from the world's stored `splatKey` (#12). No glTF splat file. | visual only |
| Stage | Layout DXF | Built in | `stage/layout.dxf` | per objects drawn |
| Stage | Cut list CSV | Built in | `cut-lists/{objectId}.csv`, registered by the build sheet (#24), one per piece | the piece's fidelity |
| Stage | Ground plan and section at 1:50 (PDF) | Built in | `stage/ground-plan.pdf`, `stage/section.pdf` (`stagePlanPdf`, `stageSectionPdf`, #16) | plan: every visible object; section: the objects the CL cuts |
| Stage | MVR with GDTF | Built in | `stage/rig.mvr` (`rigMvr`, #16) when fixtures exist; generic GDTF profiles inside | every visible object |
| Engine | Scene layout GLB | Built in | `engine/scene.glb` | per objects drawn |
| Engine | Generated meshes | Built in | `models/{objectId}.glb` | visual only |
| Engine | Manifest JSON | Built in | `engine/manifest.json` (units metres, Y up, per-engine import note, per-object `fbx`, `lods`, `collision`) | per objects drawn |
| Engine | FBX | Built in when present | `models/{objectId}.fbx`, copied when the dress job's `output_keys` hold one. Never converted. | visual only |
| Engine | Collision meshes | Built in | `engine/collision.glb`, one `UCX_{objectId}` node per collider from `colliders()` (#17): box, or wedge for ramps | visual only if any collider comes from a generated object |
| Engine | LODs | Built in | `engine/lods/{objectId}_lod{n}.glb`, copied from the keys #17 persists in `settings["lens-games"].lods` | visual only |
| Engine | Separate textures | Soon | Textures stay embedded in each generated GLB | |
| BIM | IFC4 | Built in | `bim/scene.ifc` | per objects drawn |
| BIM | DXF (interim for DWG) | Built in | `bim/scene.dxf` | per objects drawn |
| BIM | DWG | Desktop only | Proprietary binary; ODA/RealDWG are desktop SDKs and no Worker-side writer was found. Save the DXF as DWG. | |
| BIM | Schedule CSV | Built in | `bim/schedule.csv`, `scheduleRows`/`scheduleCsv` from lens-arch (#18): furniture grouped by asset, else name, size and finish | exact only if every scheduled object is |
| BIM | USDZ for AR | Built in when present | `models/{objectId}.usdz`, copied when the dress job's `output_keys` hold one. Never converted. | visual only |

A copied file (mesh, variant, LOD, splat) is listed only when its key is under
the owner's `users/{userId}/` prefix and exists in R2. Variants are found from
the dress job row whose `r2_key` or `output_keys` holds the object's asset.

Objects drawn are visible objects excluding part nodes and splat worlds. IFC4
reconstructs supported authored boxes and ramp/stair/stepped-platform profiles;
other bodies remain explicitly labelled bounding-box proxies. Products retain
generic `IfcBuildingElementProxy` BIM classes and source provenance. Native named
material associations and `bim/schedule-map.json` link finishes and CSV records to
source/IFC IDs without changing metre schedule columns. Full names remain in
IfcText/descriptions; bounded native material labels are explained in warnings.
Nested organizational groups preserve source hierarchy while world-space poses
remain relative to the storey. No MVD certification or professional application
import compatibility is asserted. See [the IFC geometry contract and independent
readback evidence](s08-ifc-geometry.md).

DXF still uses box 3DFACE entities on `EXACT` and `VISUAL_ONLY` layers. CAD/BIM
files are Z up: scene `(x,y,z)` maps to `(x,-z,y)`; lengths remain metres. Generated
visual-only geometry is never promoted to dimensionally verified engineering
geometry. Export planning and the IFC properties preserve these limitations.

## Spike record (4 December 2026)

All writers are hand-written TypeScript with no new dependency. Each compiles
under `tsconfig.worker.json` and runs in the vitest Workers pool
(`worker/test/exports.test.ts`, 18 tests passing, including reading the GLB,
IFC, DXF, CSV and manifest back). Workers-pool timers do not advance during
compute, so CPU and memory were measured in Node 22 on a 500-object fixture
(the scene object cap), 20 runs per writer, heap growth without GC between
runs as an upper bound on memory:

| Format | Writer | Workers pool | CPU per file | Output | Heap (20 runs) | Outcome |
| --- | --- | --- | --- | --- | --- | --- |
| GLB assembly | `glb.ts`, one shared cube + node per object | pass | 7.3 ms | 116 KiB | 1.2 MiB | Built in |
| USD | `usda.ts`, text layers | pass | 2.7 ms (3 layers) | 318 KiB | 5.4 MiB | Built in |
| USDZ | none | — | — | — | — | Soon: needs usdc + zip + validation |
| FBX | none | — | — | — | — | Desktop only |
| IFC4 | `ifc.ts`, STEP text | pass | 23.9 ms | 502 KiB | 20.0 MiB | Built in |
| DWG | none | — | — | — | — | Desktop only; DXF (`dxf.ts`, 20.0 ms, 404 KiB, 22.7 MiB) ships as interim |
| LOD generation | none | — | — | — | — | Soon (#17) |

The largest writer stays far below the Workers 30 s default CPU limit and
128 MB memory per isolate. Copying a generated GLB reads one object at a time
into memory; a mesh larger than about 100 MB would not fit with its output and
is an open question for #9's Final-quality outputs.

FBX and USDZ from the 3D providers (checked against `worker/services/adapters.ts`
on 4 December 2026): **Meshy** returns every entry of `model_urls` (its API
lists `glb`, `fbx`, `obj`, `usdz`), and dress stores each as
`{prefix}.{format}` in `output_keys`, so Meshy objects export FBX and USDZ.
**Tripo** returns only `output.model_url` (GLB), so Tripo objects have no FBX
or USDZ; the targets are listed only when the file exists. No conversion is
done in a Worker.

## Independent parser check

CI job `export-parsers` writes one of each format from a fixed sample scene
(`scripts/export-fixtures.ts`: a deck, a flat yawed 30°, a generated chair,
a yawed bar with a profile and a moving head, a camera) and opens them with
third-party parsers rather than our own reader
(`scripts/validate_exports.py`, versions pinned in
`scripts/export-validate-requirements.txt`):

| File | Parser | Checked |
| --- | --- | --- |
| `rig.mvr` | pymvr, pygdtf | fixtures, positions on the bar in millimetres, orthonormal right-handed matrices, the profile's -Z beam on its focus, the moving head level along the bar, addresses, focus points, each GDTF in the archive and its mode |
| `scene.dxf` | ezdxf | audit with no errors, six faces per box, `EXACT` and `VISUAL_ONLY` layers, deck corners |
| `scene.ifc` | ifcopenshell | IFC4, metre unit, spatial structure, world extents of the yawed boxes, fixture centres |
| previs USD | usd-core | sublayers resolve, centimetres and Y up, nothing outside the default prim `/Scene`, camera lens and gate, lights, layout bounds |
| `layout.glb` | pygltflib | header and length, buffer views in range, accessor bounds, one node per drawn object |

Expected values are written out by hand in each format's axes, not computed
with the writers' code. On failure the job uploads the files as the
`export-fixtures` artifact. To run it locally:

```bash
npx tsx scripts/export-fixtures.ts export-fixtures
python -m pip install -r scripts/export-validate-requirements.txt
python scripts/validate_exports.py export-fixtures
```

The first run found the previs cameras layer at `/Cameras`, outside the root's
default prim; it is now under `/Scene/Cameras`. The Film lens's standalone
cameras download keeps `/Cameras`.

## Open

- Tripo FBX/USDZ would need a Tripo convert task in the adapter (#9); not requested here.
- Opening `rig.mvr` in Vectorworks Spotlight or Lightwright, and the USD layers in previs tools, is untested (#15, #16); the files are checked only by the parsers above.
- MVR's planned size uses fixed UUIDs; the written file can differ by a few bytes of deflate output.
- Files are delivered individually under a prefix; there is no archive writer.
- Live link tab reads `GET /api/live-links` (#21). Push and pull stay disabled until a tool add-on exists.
- Claude Design prompt 14 artboards have not been produced.

## Scene material assignments

All four packs include `materials.json` when the scene has material assignments. It preserves the full palette, owner-assigned names, explicit/effective object and nested-part IDs, hierarchy, source node hints and original geometry provenance. Its fidelity considers all recorded objects, including parts. GLB layout proxies use palette PBR values with sRGB colours converted to linear factors; USD layout proxies have display colours and material ID/name metadata; IFC generic proxies carry MaterialId/MaterialName custom properties and basic named IfcMaterial associations, with full Unicode names preserved in IfcText/descriptions. Schedule CSV resolves names and appends `Finish ID` without changing metre columns.

Copied provider GLB/FBX/USDZ files are unchanged. Scene overrides are not baked into their textures or mesh primitives. No native USD shader network, IFC material-layer binding, calibrated material property or fabrication suitability is asserted. Export planning and the material manifest state these limits. See [the validation record](s08-material-integrations.md).
