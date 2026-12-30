# World layer (#12)

> **Historical notice (22 December 2026, #440).** The open checks on this page that need a
> live World Labs world are retired, not met. Decision D1 in the register of #439 rules
> out hosted model, CAD and generation services. Uploaded scans and saved worlds are not
> affected.

The server half (world kind, World API adapter, routes, streamed upload) and the
Spark renderer shipped in #28. This page records what was added afterwards and
how it was checked.

## Inspector, Outliner and scan upload (client)

- `client/src/components/studio/world-inspector.tsx` is the inspector for a selected
  `world` object.
  - The fixed row "Lighting in a world is baked. Lights you add affect mesh objects only." shows in every state and cannot be dismissed.
  - The provenance tag is always "visual only".
  - The source is chosen from Text, Image, Panorama, Scan upload or From blockout.
  - Draft and Final each show their price in credits and in dollars, read from `GET /worlds/estimate`, before Generate is pressed.
  - Generate is the only action that calls the provider.
  - A missing key shows the server's "not configured" message.
  - A failed world shows the provider's reason, and Retry (`POST /api/jobs/:id/retry`) shows the cost of the run.
- A finished world shows:
  - point count and file size;
  - scale and ground placement;
  - the "Show collider" toggle;
  - "Flip upright";
  - exposure in stops and tint, both of which affect the splat only;
  - the clip box, with its centre and size edited in metres and its size shown to one decimal.
  - Every change is a `set params` op, so it survives a reload.
- Scan upload works like this:
  - The designer enters a capture date and location, then drops a file or picks one.
  - The named stages are Check file, Upload (with progress) and Register world.
  - The flow ends in a result card showing the capture date, location, points and size.
  - A file over 100 MB, or one that is not a splat format, is refused before upload, with the limit in the message. The server refuses it as well, with 413.
- The Outliner's World group lists each world with the "visual only" tag and an eye toggle. "+ Add world" adds an empty world node and selects it.

## Placement in metres

World API SPZ files are stored y-down, the INRIA convention, and are not
metre-true. The adapter now stores `metricScale` and `groundOffset` from
`assets.splats.semantics_metadata`. Out-of-range values are dropped rather than
guessed. `flipY: true` is also stored.

A World that an earlier release left undelivered is put in the scene later from
its stored files. That release did not store the provider's scale and ground
height, so the World keeps the placement it has in the scene (a new one: scale 1,
offset 0) and `providerGroundOffset` is null. It may need placing by hand.

`worldFrameGroup` applies uniform metric scale, subtracts the ground offset in
raw coordinates and then rotates 180° about X when `flipY` is set. This makes the
translation positive with the flip on and negative with it off. The splat and
collider share this transform; actual provider collider alignment remains an
external acceptance check.

These fields are optional in the params schema, so worlds stored earlier stay
valid; they read as scale 1, offset 0 and flip on.

**Yaw and provider ground (#162).** `yaw` is an optional placement rotation in
degrees (±360, the inspector stores (−180, 180]) about scene +Y. `worldFrame`
returns it in radians and `worldFrameGroup` applies it after the upright flip
(Euler order `YXZ`), on the one group that holds both the splat and the
collider, so they stay aligned at any yaw. Absent means 0: a world saved earlier
places exactly as before. `providerGroundOffset` keeps the World API's
`ground_plane_offset` as it arrived (null when absent or out of range). Only the
generation pipeline (source `worlds`) and a take restore (source `takes`) write
it. For every other write (`set params` over HTTP or the socket, a `remove` +
`add` of the same id in one batch, a `PUT /api/scenes/:id` replacement,
commands) the Scene Graph carries over the stored value of a world that already
exists and drops the field from a new world. Registering a scan over a
generated world clears it to null. "Align ground to floor deck" writes it back
into `groundOffset`.

**Primary convention verified on 2026-12-08.** The [official third-party rendering
guide](https://docs.worldlabs.ai/api/rendering-spz) specifies centre × metric scale,
then y minus ground offset, then renderer-axis conversion; linear Gaussian sizes
receive scale only. Spark handles decoded linear sizes before the shared group
transform. Earlier integrations informed the original implementation while the
primary page was inaccessible; this audit supersedes that source limitation.
A new regression reproduced a 0.6 m ground error with flip off, scale 2 and offset
0.3 m. Both flip settings now match the documented formula. No live provider
output is substituted by this analytic test.

## Clip box

The `SplatEditSdf` box is now a child of its `SplatEdit`, so Spark collects it.
Before this change it was only registered with `addSdf` and had no parent, so it
sat at the scene origin rather than at the world. The box is placed in scene
metres and then attached to the splat with `attach`, which keeps the same world
placement inside the scaled, flipped frame. Spark reads an SDF's size from its own
`scale`, not its world scale. The edit stays under the splat, so it clips only
that world.

## Point counts

`worker/services/splatHeader.ts` validates bounded container metadata before scan
registration. It never trusts a browser-supplied point count. Gaussian PLY requires
a complete header and Gaussian attributes (standard or packed); ordinary XYZ/mesh
PLY is refused. SPZ v1–3 checks the16-byte NGSP header, with only16decompressed
bytes retained. SPLAT requires a positive multiple of32bytes. KSPLAT v0.1 checks
section/allocation counts and minimum size. SOG v2 reads only a bounded ZIP
central directory and≤64KiB metadata entry, never inflating texture entries in
the Worker. Unsupported/malformed headers return400 without adding a World.
These checks do not validate every point or texture; decoder failures still
appear as viewport notes. SOG v3 uses another quaternion encoding and is not
accepted by this Spark2.4 integration.

Unknown counts are refused on the provisional phone layout. Reduced worlds now
set the shared SparkRenderer `lodSplatCount` target; `lodScale` alone was not a
point cap. Multiple layers share the lowest active target, restored on removal.
Small non-LOD layers and decoder buffers still consume memory; the target is
not a total resident-memory bound. LOD requires decoding/building the source,
so the100MiB upload limit and conservative admission rule remain relevant.
Physical phone GPU and production large-world measurements remain outstanding.

## Fixed: a world drawn as a grey box

The viewport fell back to the `box` renderer for `world` objects. It drew an
opaque box the size of the scene footprint that hid the splat and the set. A world
is now drawn only by `mountWorld`.

## Browser check (Chromium with SwiftShader, local `wrangler dev`, 2026-12-07)

The test file was a generated 7,281-point PLY in the y-down convention: a red 12 m
floor and a 4.8 m green column pointing "up" (−y). A grey mesh box stood beside it.
All 16 checks passed:

- The scan's point count was read from the header; the client had sent 1.
- The splat was drawn with the mesh box in the same viewport.
- With the flip on, the column stands above the floor. With it off, the column hangs below the floor and is hidden by it.
- The legend names the splat and the mesh.
- A clip box 2 m high removes the column above 2 m and keeps the floor.
- Tint `#3050ff` at −1 stop turns the floor dark blue, while the mesh box's pixels are unchanged (95, 101, 98 before and after).
- The inspector shows the baked-lighting row, 7,281 points, 483.9 KB and the scan card.
- Final is priced at 124 credits and $2.48.
- Generate without a key shows "not configured".
- A browser scan upload ended in its result card.
- A 101 MB file was refused with "at most 100 MB".
- A 700,000-point `.splat` was counted from its size. At 390 × 844 it shows "not loaded on this layout · 700,000 points (budget 150,000)".
- No console errors apart from the expected 503.

## Still open

- **A real World API world.** Generation, the orientation and placement of a Marble SPZ, and collider alignment all need `WORLDLABS_API_KEY` and paid credits, which were not used.
- **Point budgets on a phone GPU.** They have not been measured on one; SwiftShader is not representative.
- **Design evidence.** Prompt 5 was subsequently produced in the authorized private Design project. Private artboard URLs and exports are not published in this repository. This is no longer a missing-artboard blocker.

## S07 integration regression

PRs #43 and #46 overlapped in the World inspector and shared constructors.
The integrated version retains #43's metre placement and header point counts,
#44's nested outliner, and #46's distinct `/api/scenes/:id/dress/jobs` response
(`{ jobs, creditsSpent }`). The render queue keeps `/api/scenes/:id/jobs`.
One typed World constructor and one byte formatter are shared by client/server.

`tests/e2e/studio.spec.ts` now exercises the real local upload/R2/resolver path
with a deterministic 121-point `.splat` file, beside two editable mesh objects.
It checks capture metadata, server-derived visual-only provenance, rendering,
collapsed/expanded hierarchy, a persisted mesh edit, and reopen. The first run
exposed an unhandled asynchronous error during scene rebuild. After the cleanup
fix, the Chromium run passed with no page errors. The file is a synthetic format
fixture, not a World Labs output or a physical-phone performance benchmark.

Spark renderers are shared per viewport scene and released when the last world
layer leaves it. Splat initialization failures become visible viewport notes;
late decoded splats and colliders are disposed after navigation. Client lifecycle
tests cover shared/isolate ownership, failed decode, cleanup during decoding and
collider parsing after cleanup. The inspector also refuses generation while its
price is unavailable and reports malformed upload responses instead of hanging.

Real World Labs output/placement and a physical phone GPU benchmark still
require the separate acceptance evidence listed above. Prompt 5 design
deliverables were subsequently completed privately, as recorded above. No paid request or production provisioning was used for this check.

## Scan transfer recovery (#12 follow-up)

Cancel upload aborts the active XHR and never starts registration for that
cancelled transfer. Leaving the inspector also aborts a pending transfer and
ignores late completions. Retry keeps the selected file and capture fields;
when upload succeeded but registration failed it reuses the stored key rather
than transmitting the file again. Registration already in flight is allowed to
finish; Cancel is offered during transfer, not as a rollback of a committed
scene operation. A transfer has a ten-minute request timeout with a readable
retry error. The 100 MiB upload limit is unchanged.

The real-file Chromium regression uses the unchanged ten-point CC0 SPZ fixture
recorded in `tests/fixtures/world/README.md`. It cancels the first transfer,
asserts no registration, retries through local R2 and waits for Spark to report
ten loaded splats beside an editable mesh. DOM tests cover cancellation, late
completion, unmount cleanup and registration retry without a second upload.

Deployment status changed on2026-12-08: [World Labs' discontinuation notice](https://docs.worldlabs.ai/discontinuation)
says the World API ends January8,2027, purchases/auto-refill end December8,2026,
and direct existing asset links remain until February28,2027. Atlas is a separate
product with separate keys/contracts. Local scan import and rendering remain
independent of this provider. Do not infer replacement compatibility or live
provider acceptance from local tests; selecting a future provider is an owner
decision. No paid jobs or new infrastructure were used for these checks.

## Additional real-file compatibility evidence (2026-12-08)

`tests/fixtures/world/README.md` records pinned CC0 sources, hashes and conversion
commands. Unchanged ten-point PLY/SPZ and105128-point SPZ, plus derived ten-point
SPLAT/KSPLATv0.1/SOGv2, decode through authenticated local R2 and the installed
Spark renderer. These are reusable test samples, not World Labs outputs.
The automated path includes real upload/registration, server-derived counts,
3D viewport load notes, visible render statistics and page-error checks.
Local frame statistics are observations during this run, not a sustained GPU
benchmark or proof of a physical phone budget. No paid generation was used.

Range tests cover bounded/open-ended/suffix reads. An out-of-range request
previously returned206; it now returns416 and `Content-Range: bytes */size`.
Malformed/multipart ranges receive the full file; mismatched If-Range also gets
a full response. Bodies remain streamed from R2 with private caching.

Primary World API generation/operation schemas now confirm private permissions,
settled `cost.total_credits` and semantics metadata. Requests explicitly set
`permission.public=false`; accounting records provider credits separately from
product pricing. See [provider register](providers.md#world-labs) for current
pricing, commercial terms and the announced service retirement. The source's
metric fields are verified; actual World Labs output alignment remains a live
acceptance dependency. No provider replacement is silently selected.


## Renewed lifecycle and validation audit (2026-12-08)

Both #43 and #46 are merged. This follow-up preserves their unique placement,
outliner and Dress routing fixes. S08's separate #87–#89 provider job, generation
ordering and full provider-output validation work is not duplicated here.

Reproduced regressions and fixes:

- A rotated World rotated its scene-space clip centre a second time. Both the
  outline and the SDF now retain scene-space centre, size and orientation inside
  the world's flipped/scaled frame. Matrix tests combine a 90° yaw, 2× metric
  scale and 0.3 m ground offset. These are deterministic transform checks, not
  evidence of alignment against an actual Marble output.
- Hiding a World left its asset request running. Each mount now owns an abortable
  authenticated fetch and passes a stream to Spark. Removal/navigation aborts
  splat and collider transfers. The bridge closes at cancellation/error because
  Spark's next-chunk callback expects EOF; transport errors are retained and
  partial data is never reported as loaded. Parsing already in flight is disposed
  after it settles. Spark does not expose a hard cancellation interface for its
  CPU LOD builder, so aborting download is not a claim of immediate termination
  of an already-running build.
- Replacing collider materials with wireframe released GPU textures but leaked
  native ImageBitmaps. The shared owned-texture disposer closes them once.
- PLY header checks incorrectly accepted Gaussian fields from another element.
  Only vertex fields count, and `end_header` must be a complete header line.
  A follow-up tokenizes element declarations so renderer-supported spacing does
  not hide an element boundary; malformed declarations and duplicate vertex
  elements are rejected even when the first declares zero points. Chromium also loads a header-only whitespace variant
  of the CC0 PLY; its binary point payload remains unchanged.
  This remains a bounded container/header check, not complete point validation.
- A cached estimate survived a failed refresh and still enabled Generate.
  Generate and Retry now require a successful completed estimate refresh, with
  an explicit Retry estimate action. Failed reads do not say prices are absent.
  Retry shows the current quote for the failed job's quality. Failed reference
  uploads are caught; an earlier reference is cleared before replacement.
- Spark's LOD-only output has zero base-array splats while still rendering its
  LOD data. The legend now reports LOD readiness and the server-recorded source
  count separately. Known files within budget skip unnecessary LOD construction.
  The renderer target controls selection, not full source download or memory.

The provider controls show the official retirement notice without selecting or
activating a replacement. Current commercial terms, API contracts, billing units
and product/provider price separation remain in [the provider register](providers.md#world-labs-world-api).
No live provider calls, paid requests, provisioning or new terms acceptance were
performed.

### Reproduce

```sh
npm ci
npm run check
npm test
npm run test:e2e -- tests/e2e/world-validation.spec.ts tests/e2e/gltf-decoders.spec.ts
# Opt-in, current desktop renderer only; default CI skips this observation.
WORLD_LAYER_BENCHMARK=1 npm run test:e2e -- tests/e2e/world-benchmark.spec.ts
```

The application limit is 104,857,600 bytes (100 MiB). Cloudflare's request limit
is determined by the domain plan; [current platform limits](https://developers.cloudflare.com/workers/platform/limits/)
list 100 MB for Free/Pro and 200 MB for Business. Local R2 streaming tests do not
verify the deployed edge boundary or prove the account's domain plan. Validate
that boundary on the owner's authorized deployment before advertising it.

### Remaining acceptance evidence

- An existing legitimately reusable World API SPZ plus its collider and semantics
  metadata, with permission to test, or an explicitly authorized live generation:
  actual provider orientation, scale, ground and collider alignment remain open.
- Physical phone GPU tests and representative production-size captured worlds.
  Desktop phone-size emulation is not a phone GPU benchmark. GPU resident memory
  was not measured. Existing point budgets remain provisional.
- An owner decision about the retiring World API and any replacement's independent
  terms, credentials, billing and schema. Local scan support is independent.
- The initial benchmark's degenerate repeated-centre workload stalled in Spark's
  Tiny LoD builder for 90 seconds. Its failure is retained in the work ledger;
  a spatial grid is used for useful synthetic observations. This does not prove
  all malformed or adversarial LOD inputs terminate promptly.


### Available desktop GPU observation

[Recorded observations](world-budget-observations-2026-12-08.json) retain source
hashes, bytes, canvas sizes, readiness timing, all four displayed FPS samples and
actual WebGL renderer metadata. The 11-case local run used Chromium with ANGLE
Metal on Apple M3 Pro. Readiness is upload + registration + decoder readiness,
not a separate GPU-upload or production-network latency measurement. FPS samples
begin after 2.25 seconds of settling and cover only the current fixed camera.

| Workload | Source points | Bytes | Canvas | Readiness | Four displayed FPS samples |
|---|---:|---:|---|---:|---|
| Unchanged CC0 cat SPZ | 105,128 | 1,997,316 | 650 × 426 | 275 ms | 60, 60, 60, 60 |
| Synthetic grid, phone-size desktop emulation | 150,000 | 4,800,000 | 390 × 200 | 201 ms | 23, 22, 22, 22 |
| Synthetic grid, Draft | 500,000 | 16,000,000 | 650 × 426 | 438 ms | 11, 11, 11, 11 |
| Synthetic grid, reduced LOD target 500k | 1,000,000 | 32,000,000 | 650 × 426 | 2,083 ms | 7, 7, 7, 7 |

The grid preserves ten fixture covariances/colours at generated positions; it is
not a captured environment or a claim of equivalent real-world rendering cost.
The poor larger-grid frame rates do not establish a production-ready budget.
The renderer target is not an exact aggregate point or resident-memory cap.
Physical-phone, representative production-world and sustained camera-motion
benchmarks remain outstanding. No GPU memory value is invented (`null`).

## World inspector UI pass

- Placement: Scale (unitless, greater than 0, at most 100,000) and Ground offset
  (metres, within ±1000 m) are editable and saved as one `set params` op each.
  Invalid values are refused with a message and no op. The convention line reads
  "+Y up · front faces +Z · ground at Y 0". Yaw (degrees, within ±360) has a
  field and two quarter-turn buttons (90° anticlockwise and clockwise); they
  are reached with Tab and Enter and add no shortcut key. "Align ground to floor
  deck" restores the World API's ground offset (`providerGroundOffset`) after an
  edit. It is hidden for scans and when no provider value exists (worlds saved
  before #162) and disabled when the ground already matches it.
- Shortcuts (registered in `client/src/lib/shortcuts.ts`, off while typing):
  K adds or removes the keep-inside clip box, Shift+L toggles the collider
  wireframe (only when a collider exists), `,` and `.` step exposure down and up
  by 0.5 stops, and U
  opens the scan file picker (off while a transfer or registration runs).
  Generate has no single-key shortcut because it spends credits. The registry
  refuses duplicate keys, so these avoid keys other Studio panels hold while a
  World can be selected: `[` `]` step the Film prime lens, plain L copies a take
  link and A approves a take in the Takes panel.
- Scan: a visible Choose file button, a focus ring on the drop zone, a note that
  adding a splat is local processing with no paid job, and a reason plus next
  step for point clouds (e57, las, laz), meshes (obj, fbx, glb, gltf) and
  footage or photo archives (mp4, mov, zip).
- The viewport announces "Generating world · name" for visible queued or running
  worlds, with no percentage because no real progress is reported.
