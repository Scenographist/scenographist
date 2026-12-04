# Handoff packages (#20)

Packages are planned from a scene, frozen into `export_packages.snapshot`, and
written by the queue consumer one file per message to R2 under
`users/{userId}/exports/{packageId}/`. Every file is labelled `exact` or
`visual only`: a file is `exact` only if every object drawn in it is exact.
Generated objects are always drawn as measured boxes in CAD/BIM files; their
meshes are never written into IFC or DXF. No export calls a provider or a
Workers AI model, creates a generation job, or spends credits.

## API

| Route | Purpose |
| --- | --- |
| `POST /api/scenes/:id/exports/plan` `{kind, options}` | The exact file tree, sizes, fidelity, warnings and target badges. Writes nothing. |
| `POST /api/scenes/:id/exports` | 202 `{id}`. Inserts the package and one `export_files` row per planned file, sends one queue message per file and a final message. `RL_GENERATION`. |
| `GET /api/exports/:id` | Status (queued, running, succeeded, failed), error, and each file with its status and download URL. |
| `GET /api/exports/:id/files/*` | Streams one written file. Owner only; any other account gets 404. |

`kind` is `previs`, `stage`, `engine` or `bim`; `options.target` (`ue5`,
`unity6`, `godot4`) applies to the Engine pack. Each dialog shows a
"Copy as curl" command for the create request.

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
| Previs | USD scene, layout and asset layers | Built in | `previs/scene.usda`, `previs/layout.usda`, `previs/assets.usda` | layout: exact only if all objects are; assets: visual only when any generated object exists |
| Previs | Generated meshes | Built in | `models/{objectId}.glb` (copied from the object's stored GLB) | visual only |
| Previs | Cameras and lights layers | Soon | Film lens (#15) | |
| Previs | Shot list PDF, plan views PDF | Soon | Film lens (#15) chooses the PDF writer | |
| Previs | World plate (PLY/SPZ) | Soon | World layer (#12); copied as visual only once a scene has a world. No glTF splat file. | |
| Stage | Layout DXF | Built in | `stage/layout.dxf` | per objects drawn |
| Stage | Cut list CSV | Built in | `cut-lists/{objectId}.csv`, registered by the build sheet (#24), one per piece | the piece's fidelity |
| Stage | Ground plan and section at 1:50 (PDF), MVR with GDTF | Soon | Stage lens (#16) | |
| Engine | Scene layout GLB | Built in | `engine/scene.glb` | per objects drawn |
| Engine | Generated meshes | Built in | `models/{objectId}.glb` | visual only |
| Engine | Manifest JSON | Built in | `engine/manifest.json` (units metres, Y up, per-engine import note) | per objects drawn |
| Engine | FBX | Desktop only | Autodesk's FBX SDK is a desktop SDK | |
| Engine | Collision meshes, LODs | Soon | Games lens (#17) | |
| Engine | Separate textures | Soon | Textures stay embedded in each generated GLB | |
| BIM | IFC4 | Built in | `bim/scene.ifc` | per objects drawn |
| BIM | DXF (interim for DWG) | Built in | `bim/scene.dxf` | per objects drawn |
| BIM | DWG | Desktop only | Proprietary binary; ODA/RealDWG are desktop SDKs. Save the DXF as DWG. | |
| BIM | Schedule CSV | Built in | `bim/schedule.csv`, grouped by group and kind until lens-arch (#18) | per objects drawn |
| BIM | USDZ for AR | Soon | Needs a usdc writer, zip packaging and Quick Look validation | |

Objects drawn are the visible objects that are not `part` nodes (#23). Objects
with status `blockout` export as grey boxes at their size; the plan warns
"N objects are still blockout and will export as grey boxes". IFC writes each
object as an `IfcBuildingElementProxy` extruded box with
`Pset_ScenographistProvenance` (Provenance, Status, Group, ScenographistId);
generated objects are named "… (visual only)". DXF uses 3DFACE entities on
layers `EXACT` and `VISUAL_ONLY`. CAD/BIM files are Z up: scene (x, y, z) maps
to (x, −z, y); all lengths are metres.

## Spike record (4 December 2026)

All writers are hand-written TypeScript with no new dependency. Each compiles
under `tsconfig.worker.json` and runs in the vitest Workers pool
(`worker/test/exports.test.ts`, 12 tests passing, including reading the GLB,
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
is an open question for #9's Final-quality outputs. Variants in `output_keys`
(FBX, USDZ) do not exist until dress (#9) stores them; the copy reads
`object.asset` (the GLB) today.

## Open

- Previs splat plate, cameras, PDFs, MVR, LODs, collisions: blocked on #12, #15, #16, #17.
- Reading FBX/USDZ variants from `output_keys`: blocked on #9.
- Packages are exported from the scene as it stands at creation (snapshot), not pinned to a take (#10).
- Files are delivered individually under a prefix; there is no archive writer.
- Live link tab reads `GET /api/live-links` (#21). Push and pull stay disabled until a tool add-on exists.
- Claude Design prompt 14 artboards have not been produced.
