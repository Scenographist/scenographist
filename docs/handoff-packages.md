# Handoff packages (#20)

Packages are planned from a scene, frozen into `export_packages.snapshot`, and
written by the queue consumer one file per message to R2 under
`users/{userId}/exports/{packageId}/`. Every file is labelled `exact` or
`visual only`: a file is `exact` only if every object drawn in it is exact.
Generated objects are always drawn as nominal bounding-box proxies in CAD/BIM files; their
meshes are never written into IFC or DXF. No export calls a provider or a
Workers AI model, creates a generation job, or spends credits.

See [Package receipts](package-receipts.md) for recording what was delivered and to whom, and
[Package links](package-links.md) for letting a recipient download one.

## API

| Route | Purpose |
| --- | --- |
| `POST /api/scenes/:id/exports/plan` `{kind, options}` | The exact file tree, sizes, fidelity, warnings and target badges. Writes nothing. |
| `POST /api/scenes/:id/exports` | 202 `{id}`. Inserts the package, one `export_files` row per planned file and the dispatch intent in one batch, then sends one queue message per file and a final message. Once the rows exist the answer is always 202 with the package id, even when a send fails; recovery finishes the dispatch (see [Dispatch and repair](#dispatch-and-repair-469-470-471)). 503 with nothing written when recovery cannot be registered. An optional `Idempotency-Key` header (1 to 200 characters) names the request: a repeat by the same account answers with the first package. `RL_GENERATION`. |
| `GET /api/scenes/:id/export-history` | The scene's packages, newest first, 10 at a time: destination, options, status, dates, the frozen source (`revision`, `bounds`, `units` and the take, or `take: null` for the live scene), and how many files were written and are no longer stored, with the first three paths. `next` is the package id to pass as `?before=` for older ones, or `null`. Owner only (404 otherwise); writes nothing. |
| `GET /api/exports/:id` | Status (queued, running, succeeded, failed, cancelled), error, the same frozen `source`, and each file with its status and download URL. |
| `GET /api/exports/:id/files/*` | Streams one written file. Owner only; any other account gets 404. For the owner, a file that cannot be served is also 404, with a message naming the path and package and the reason: not written yet, could not be written (with the writer error), cancelled before it was written, link expired (the stored file is gone), or no such file in the package. The reasons match the readiness file states, so a copied link that is opened later still identifies its package. |
| `POST /api/exports/:id/cancel` | Cancels a queued or running package (#160). Owner only (404 otherwise); 409 once it has succeeded or failed; repeating it is harmless. |
| `GET /api/exports/:id/archive` | Store-only ZIP of every manifest file in a succeeded package, paths and bytes unchanged, streamed from R2 one file at a time with Content-Length (#160). Owner only (404 otherwise); 409 before success or for an incomplete manifest; 413 past the 4,096-file application ceiling or ZIP32 limits; 422 for an unsafe/oversized entry name. Per-file delivery stays. When a stored file has expired, the direct URL still answers 200 with the full Content-Length, because the headers go out before streaming. The stream then fails at the first missing file, so the browser reports a failed or incomplete download and no complete ZIP arrives. This is deliberate (#260). The Export dialog avoids it by re-reading readiness at the click (#285): it names the expired files and starts nothing. |
| `HEAD /api/exports/:id/archive` | The same ownership, manifest and ZIP-limit checks and headers, with no R2 body reads. Does not promise that each R2 object still exists. |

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
Download ZIP first sends a metadata-only HEAD. A refusal is an alert with
Retry ZIP; on acceptance a native browser download makes one GET. Each manifest
file costs one R2 GET, with no extra per-file HEAD pass and no full-package
browser buffer. GET verifies stored lengths and streaming byte counts. A missing
or changed R2 object fails the download stream after headers have been sent;
the browser reports that failure, rather than receiving an incomplete valid ZIP.
Cancelling the download cancels the active source read and opens no later file.
An already pending R2 GET cannot be aborted by this API; its body is cancelled
when it arrives. This cancels delivery, not the already succeeded package.

The 4,096-file application ceiling bounds metadata and sequential R2 reads; it
is not a guarantee for every hosting plan. Owners must verify their deployment's
subrequest limits before serving large packages. Cloudflare's current
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
list a 10,000 default paid-plan subrequest limit and lower free-plan limits.
The route uses a
[FixedLengthStream](https://developers.cloudflare.com/workers/runtime-apis/streams/transformstream/)
to preserve Content-Length. No hosting configuration or paid service is changed.

## Queue

Export messages share the generation queue with `kind: "export"`. Bodies
without `kind` are generation messages and run unchanged; dress (#9) owns the
eventual union and adapter dispatch. A writer failure is deterministic, so the
file is marked failed at once; when every file has finished the package is
settled as succeeded, or failed with a message naming each failed file. The
final message retries while files are pending, and the last file message also
settles the package. Failures never touch `generation_jobs`. No second queue
was needed (see spike).

## Take identity and cancelled uploads (#488, #489)

Migration `0026_export_take_source_cleanup.sql` adds
`export_packages.take_source` and the `export_repairs` reason `cleanup` (the
table is rebuilt with its rows, because a CHECK cannot be altered). Apply it
before deploying a Worker with this code: without the column
`POST /api/scenes/:id/exports` fails with 500. A previous Worker ignores the
column and resolves a `cleanup` row without acting on it.

Rolling back to a Worker without this code therefore drops unfinished
cleanup: its recovery resolves every open `cleanup` row of a package it
looks at (a `cleanup:` target never names a pending file), and abandoning a
package resolves them too, without deleting the object. The object stays in R2 under the package prefix with no record, and
redeploying this Worker does not reopen the row. No file a package kept is
affected. The previous Worker's stall query also counts an open `cleanup` row
as an open repair, so it does not open a `stalled` record for that package.
Before rolling back, list what would be left:
`SELECT package_id, target FROM export_repairs WHERE reason = 'cleanup' AND resolved_at IS NULL`;
after rolling back, delete those objects by hand (key: the package's
`r2_prefix` and the file's `path`) or redeploy this Worker first.

- **One take per package.** A package created from a take stores the take's
  id, number, name and scene revision in `take_source`, read from the same row
  as the snapshot. Every writer and the readiness view state the take from
  that record, including on a retry and after the take is renamed or deleted;
  a package created later carries the name the take has then. A package
  stored before the column reads the take row, as before.
- **Cancelled uploads.** When a file ends failed while its object is being
  stored (the package was cancelled, recovery gave the file up, or a duplicate
  delivery failed it), the consumer writes an `export_repairs` row (`reason`
  `cleanup`, `target` `cleanup:{fileId}`) before it deletes the object. If the delete fails the
  message is retried, not acknowledged. A redelivered message of a failed file
  deletes its object again, with or without a row. The recovery alarm and the
  hourly sweep finish open rows; they are not subject to the repair budget
  and stay open until the object is gone. An object is deleted only while its
  file row is `failed`; a file written before the cancel is `succeeded` and
  is kept. An object that is already missing counts as cleaned. Recording a
  row arms the package's recovery alarm. An open row is not counted against
  the package's recovery budget, and it does not stop the sweep from opening
  a `stalled` record for a package whose messages were lost.
- **Cost.** The file rows do not say whether a cancelled file reached the
  storage step, so every file message of a cancelled package reads its file
  row and, for a failed file, deletes its object (usually absent) and closes
  any open row. During a storage outage each such message is retried to its
  last attempt and leaves a `cleanup` row (and a `lost_file` row, which
  recovery resolves at once for a cancelled package). The alarm and the sweep
  work through at most 25 `cleanup` rows of a package per pass
  (`CLEANUP_BATCH`), least recently tried first, and leave the rest for the
  next pass. One sweep (up to 50 packages) can thus add up to 1,250 cleanup
  attempts, each an R2 delete, an R2 head when the delete fails and a D1
  write: about 3,750 subrequests during a storage outage, on top of the
  sweep's other work. That fits the paid plan's limit but not the free plan's.
  While any `cleanup` row of a package stays open its recovery alarm re-arms
  every 60 seconds, without limit, since nothing else deletes the object; each
  failed attempt increments the row's `attempts` and stores the error in
  `detail`, so a delete that keeps failing shows there (and in the Worker log)
  and is an operator's to resolve.

## Dispatch and repair (#469, #470, #471)

Migration `0025_export_dispatch.sql` adds `export_dispatches` and
`export_repairs`. Apply it before deploying a Worker with this code: without
the tables `POST /api/scenes/:id/exports` fails with 500. Rolling the Worker
back needs no schema change; the previous Worker ignores both tables.

- **Dispatch.** The producer registers a recovery alarm (a `GenerationJob`
  object named `export:{packageId}`, storing only the package id) before it
  writes anything, as generation jobs do. `export_dispatches` is inserted in
  the same batch as the package and file rows; `sent` counts the messages
  (files in insertion order, then the final message) the queue has accepted.
  A failed send leaves the row `pending`. The alarm fires after 60 seconds and
  then every 60 seconds, up to 240 times (alarms that only wait on a
  repair are not counted), and sends from `sent` onwards; the
  hourly cron re-arms the alarm for every pending row. Sends are at least
  once: after a lost acknowledgement a batch is sent twice, the consumer skips
  finished files and R2 keeps the first object. A cancelled package sends
  nothing more and its row becomes `abandoned`. When the budget runs out the
  unsent files are marked failed and the package is settled.
- **Idempotency-Key** (optional, 1 to 200 characters) names the request for
  its user: a repeat with the same scene, kind and options answers with the
  first package. The same key with a different scene, kind or options is
  refused with 409 and creates nothing.
- **Consumer.** An export message is acknowledged on its last attempt
  (`MAX_START_ATTEMPTS`) only after an `export_repairs` row is written.
  `reason` is `waiting_finaliser` (files still pending, nothing failed),
  `lost_finaliser` or `lost_file` (the attempt threw, for example on a
  database error; `detail` holds the message). If the row cannot be written
  the message is retried instead, so the consumer's `dead_letter_queue` in
  `wrangler.toml` receives it. A fault before a file is started is retried
  with the file written once; after that point a redelivery runs the
  (deterministic) writer again and R2 keeps the first object.
- **Repair.** A slow package is never failed; only a stall is counted.
  - A file message the consumer gave up on (`lost_file`) is not in the queue,
    so the alarm sends it again at once, with a final message.
  - A final record (`waiting_finaliser`, `lost_finaliser`, `stalled`) only
    watches: its files' messages were sent and may still be queued, so nothing
    is sent again while any file changes state. The last file message settles
    the package, as before, however late it arrives.
  - A stall is 30 minutes (`EXPORT_RECOVERY.stallMs`) in which no file of the
    package changed state, or in which a message that was sent again did not
    finish its file. On a stall the unfinished files and a final message are
    sent again and `attempts` goes up; any file changing state sets a final
    record's count back to 0. After `MAX_REPAIR_ATTEMPTS` (3) stalled resends
    and one more stall, the files still unfinished are marked failed with
    "Lost before it was written…" and the package is settled as failed. A
    consumer invocation cannot outlast a stall, so no write is in flight then;
    a delivery that turns up afterwards writes nothing, and one that was
    mid-write removes its object.
  - A repair whose file or package has finished is resolved without sending.
- **Sweep and dead letters.** The hourly cron works through pending
  dispatches and open repairs, least recently swept first (50 per run). It
  also gives a `stalled` final record to any dispatched package still queued
  or running whose `updated_at` is older than the stall budget and that has no
  open record. That covers messages that went to the dead-letter queue (for
  example the whole database was down, so no repair row could be written) or
  were lost: the stall rule above then sends the files again, roughly 30 to
  90 minutes after the outage, or fails the package after the budget. Nothing
  consumes the dead-letter queue itself, and nothing needs replaying from it;
  inspect or purge it in the Cloudflare dashboard (Queues), and to act sooner
  than the sweep, cancel the package and export again.
- **Finalising** is repeatable: settling only changes a package that is still
  queued or running, so a duplicate final message leaves status, error and
  `updated_at` as they were.
- **Storage.** A failed R2 write is retried in the same delivery, 3 attempts
  with 250 ms and 500 ms pauses (`STORAGE_RETRY`). Writes stay conditional, so
  a retry after a lost answer keeps the first stored object. If all PUT replies
  fail, one final HEAD reconciles an already-stored object. Cancellation stops
  further PUT retries. If storage cannot confirm whether bytes were committed,
  the terminal file state and cleanup intent commit together in D1. The alarm
  or sweep resolves that intent after storage recovers, even with no redelivery.
  A terminal store failure still reports "Could not store {path}: storage was
  unavailable after 3 attempts (…)". A writer error is still recorded at once
  as "Could not write {path}: …" and storage is not touched. A storage fault
  inside a writer (reading a source mesh) is a writer error and is not retried.

`worker/test/export-recovery.test.ts` injects every fault locally: packages of
0, 1, 99, 100 and 101 files, a rejected send on each batch, a lost
acknowledgement, a failed cursor update, duplicate finalisation, a database
read failing once or on every attempt, and R2 failing once or always. Each
case ends by checking one package row, the SHA-256 of every stored file and
one terminal status.

Not covered: the alarm's 240-attempt budget and the cron trigger are not
driven end to end, and no test runs against Cloudflare's own Queues retry and
dead-letter delivery.

At-least-once deliveries can resume a running file after interruption. R2 writes
use conditional create (`etagDoesNotMatch: "*"`), so a duplicate reuses the first
complete stored object and its actual size. A losing completion never removes
a successful delivery's file. Cancellation cleans up only a file still marked
cancelled, preserving files that completed before the owner cancelled the rest.
See the [R2 conditional-write contract](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/).

## Pack contents and target status

Only `Built in` targets appear in a file tree; every other badge carries its
reason. The table is `worker/services/export/targets.ts`.

`Built in` means the format can be written, not that this package has the file.
The plan also returns `inPackage` for each target (#842,
`worker/services/export/target-status.ts`), and the Export sheet shows it before
export:

| State | Shown as | Meaning |
| --- | --- | --- |
| `included` | Included | `paths` lists its files. A `reason` says what it leaves out, such as a hidden fixture |
| `omitted` | Omitted | The scene has something for it that is not written: hidden, left out by an option, or missing from storage |
| `optional` | Not needed | The scene has nothing for it, such as no lighting fixtures |
| `unavailable` | Unavailable | It cannot be written here |

The plan is `complete` only when nothing is omitted, partly included or left out
by an option. That describes the package's contents. It does not say that any
receiving tool has opened it.

| Pack | Target | Status | Files | Fidelity |
| --- | --- | --- | --- | --- |
| Previs | USD scene (shared writer, #15) | Built in | `previs/scene.usda` (root, sublayers the others), `previs/layout.usda`, `previs/assets.usda` when a generated object exists | each layer states its mark in `customLayerData.scenographistProvenance`; the manifest uses the same mark |
| Previs | Generated meshes | Built in | `models/{objectId}.glb` (copied from the object's stored GLB) | visual only |
| Previs | Cameras and lights layers | Built in | `previs/cameras.usda` (`writeCamerasUsda`: the #15 camera prims under `/Scene/Cameras`, so a reference to the root's default prim keeps them) when cameras exist; `previs/lights.usda` (fixtures as `SphereLight` + `ShapingAPI`, aimed at focus) when fixtures exist | cameras: every visible object; lights: the fixtures |
| Previs | Shot list PDF | Built in | `previs/shot-list.pdf` (`shotListPdf`, #15) when shots exist | every visible object |
| Previs | Shot list CSV | Built in | `previs/shot-list.csv` (`shared/export/shot-list-csv.ts`, #563) when shots exist: one row per shot with its camera, frame range, focus, marks and notes. Text and IDs that could start a formula are written after an apostrophe. A package queued before this file existed does not gain it. | exact saved values |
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
| Engine | Collision meshes | Built in | `engine/collision.glb`, one node per collider from `colliders()` (#17): box, or wedge for ramps. A wall with doors is several boxes (writer profile 2). Unreal and Unity: `UCX_{objectId}`. Godot (#377): `{objectId}-convcolonly`, unique per package, imported as a `StaticBody3D` with a convex shape | visual only if any collider comes from a generated object |
| Engine | LODs | Built in | `engine/lods/{objectId}_lod{n}.glb`, copied from the keys #17 persists in `settings["lens-games"].lods` | visual only |
| Engine | Separate textures | Soon | Textures stay embedded in each generated GLB | |
| BIM | IFC4 | Built in | `bim/scene.ifc` | per objects drawn |
| BIM | DXF (interim for DWG) | Built in | `bim/scene.dxf` | per objects drawn |
| BIM | DWG | Desktop only | Proprietary binary; ODA/RealDWG are desktop SDKs and no Worker-side writer was found. Save the DXF as DWG. | |
| BIM | Schedule CSV | Built in | `bim/schedule.csv`, `scheduleRows`/`scheduleCsv` from lens-arch (#18): furniture grouped by asset, else name, size and finish | exact only if every scheduled object is |
| BIM | Dimensioned plan PDF | Built in for a scene with a wall or opening | `bim/plan.pdf`, `archPlanPdf` from lens-arch (#18, #140): walls, openings with door swings, rooms with areas, one dimension string per wall. The subtitle states the units and the source take and revision. There is no section: the lens's cut line is not saved in the scene. | per objects drawn |
| BIM | Opening schedule CSV | Built in for a scene with a wall or opening | `bim/opening-schedule.csv` (#140 H3). One row per visible opening: Opening ID, type, host wall ID and name, width along the opening, height, `Bottom (m)` (= Y − height/2) and `Head (m)` (= bottom + height), hinge and swing as saved (or the plan's drawn default), X, Z, yaw, `Fit`, provenance and source take. `Fit` reads `within host wall`, or one note per way the opening leaves its wall, measured in the wall's own frame to the millimetre: past a wall end, off the wall's centre line, sill below the wall's base, head above its top; or `no host wall` / `host wall hidden`. | exact only if every opening is |
| BIM | USDZ for AR | Built in when present | `models/{objectId}.usdz`, copied when the dress job's `output_keys` hold one. Never converted. | visual only |

A copied file (mesh, variant, LOD, splat) is listed only when its key is under
the owner's `users/{userId}/` prefix and exists in R2. Variants are found from
the dress job row whose `r2_key` or `output_keys` holds the object's asset.

Objects drawn are visible objects excluding part nodes and splat worlds. IFC4
reconstructs supported authored boxes and ramp/stair/stepped-platform profiles;
other bodies remain explicitly labelled bounding-box proxies. Authored walls are
`IfcWall`, cut by their through-openings (writer profile 2); other products retain
generic `IfcBuildingElementProxy` BIM classes. All keep source provenance. Native named
material associations and `bim/schedule-map.json` link finishes and CSV records to
source/IFC IDs without changing metre schedule columns. Full names remain in
IfcText/descriptions; bounded native material labels are explained in warnings.
Nested organizational groups preserve source hierarchy while world-space poses
remain relative to the storey. No MVD certification or professional application
import compatibility is asserted. See [the IFC geometry contract and independent
readback evidence](s08-ifc-geometry.md).

DXF still uses 3DFACE entities on `EXACT` and `VISUAL_ONLY` layers, as boxes. A wall has its
openings cut out, and those openings are not drawn; USD does the same with a closed mesh. The plan
names any opening that is not cut. Packages queued before this keep whole walls. A wall that its
openings would cut into more than 10,000 pieces is written whole and named the same way.
In the BIM package, `scene.dxf` also cuts openings that overlap each other or run past the wall's
edge; `scene.ifc` does not, so the two files differ there. The plan names each of them. CAD/BIM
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
- Per-file delivery remains available when a ZIP exceeds the application or ZIP32 limits.
- Live link tab reads `GET /api/live-links` (#21). Push and pull stay disabled until a tool add-on exists.
- Claude Design prompt 14 artboards have not been produced.

## Scene material assignments

All four packs include `materials.json` when the scene has material assignments. It preserves the full palette, owner-assigned names, explicit/effective object and nested-part IDs, hierarchy, source node hints and original geometry provenance. Its fidelity considers all recorded objects, including parts. GLB layout proxies use palette PBR values with sRGB colours converted to linear factors; USD layout proxies have display colours and material ID/name metadata; IFC generic proxies carry MaterialId/MaterialName custom properties and basic named IfcMaterial associations, with full Unicode names preserved in IfcText/descriptions. Schedule CSV resolves names and appends `Finish ID` without changing metre columns.

Copied provider GLB/FBX/USDZ files are unchanged. Scene overrides are not baked into their textures or mesh primitives. No native USD shader network, IFC material-layer binding, calibrated material property or fabrication suitability is asserted. Export planning and the material manifest state these limits. See [the validation record](s08-material-integrations.md).

## #160 regression evidence

`worker/test/export-lifecycle.test.ts` covers overlapping deliveries, cancellation
inside an actual local R2 put, preservation of an earlier completed file,
metadata-only HEAD, one GET per manifest file, incomplete manifests, missing or
changed stored objects, file/name/size limits, and cancellation during a pending
source read. Existing `exports.test.ts` covers owner/anonymous refusal,
idempotent cancellation, mid-run stop, manifest membership, option semantics,
proxy provenance and independent fflate ZIP readback. Browser coverage in
`tests/e2e/handoff-lifecycle.spec.ts` uses synthetic users and the real disposable
local D1, queue and R2: native HEAD/GET download, exact manifest/file readback,
stranger 404, completed-run 409, keyboard download, replanning and curl parity.

`tests/fixtures/exports/main-defaults.json` records ten native writer SHA-256
hashes and byte lengths from unchanged main
`dcd087ef4e380bd20017e3cbf2245442db17433e`. The synthetic scene includes authored,
blockout and visual-only geometry. `worker/test/export-defaults.test.ts` compares
current output with those external-main records. PDF/MVR timestamps are frozen
to 2026-12-08 UTC and MVR UUIDs are deterministic; separate production runs with
different wall clocks are not claimed byte-identical. For reproduction, copy
`scripts/export-default-goldens.ts`, `worker/test/fixtures/export-defaults.ts`
and the synthetic scene fixture into a detached checkout of that exact main,
then run `TZ=UTC node --import tsx scripts/export-default-goldens.ts OUTPUT_JSON`.
Never regenerate the expected hashes from changed writers to make tests pass.

`textureSize` remains an importer limit with an explicit source-texture warning;
no resize or compression is claimed. Readiness and installer presentation remain
with S08 #140. This validation requires no provider execution or paid calls.

## Cues and sound sources (`timing/`)

Every pack carries these when the scene has cues or sound sources.

| File | Contents |
| --- | --- |
| `timing/timing.json` | The saved score and sound layout, unchanged, with each source's world position |
| `timing/cue-sheet.csv` | One row for each cue: trigger, timecode, frame, seconds, ticks and 48 kHz sample |
| `timing/sound-sources.csv` | One row for each source: position, gain, distance settings, and the recording's ID and SHA-256 |

- Recordings are not copied. Send them separately and check each one against its SHA-256.
- The sample is blank when a cue falls between two samples. Ticks are always exact.
- The position is blank when a source follows an object that is not in the package.
- Nothing here plays a cue in the receiving application.

## Package details (`package-info.json`)

Every pack made from now on carries this file. It answers, without the app, what the package came from and how to read it.

| Field | Contents |
| --- | --- |
| `source` | Scene, scene revision, take, and the SHA-256 of the frozen snapshot. To check it, take `snapshot` from `GET /api/takes/:id`, sort the keys of every object by name, write it as JSON without spaces, and hash its UTF-8 bytes |
| `writer` | Application release and the profile version of each writer |
| `package` | The kind of pack and the options that were asked for |
| `files` | Each file's fidelity and units. For geometry files also metres per unit, up axis, handedness, how scene axes map to it, where object IDs are, and what the format leaves out |
| `objects` | Each object's ID, parent, status, material, where its shape came from and its stored meshes |
| `limitations`, `notIncluded` | The warnings shown before export, and what stays out |

- The file is written from the frozen snapshot, so later edits to the scene do not change it.
- Packages made earlier keep their files and gain nothing. The `packageInfoProfile` stamp decides.
- An engine package requested through the API without a target does not get this file, so its bytes stay as they were.
- `release` is `null` on a build that does not know its release.
- It holds no digest of the other files. [Package receipts](package-receipts.md) do.
