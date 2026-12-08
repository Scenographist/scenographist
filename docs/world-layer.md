# World layer (#12)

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

`worldFrameGroup` builds one group for each world. It sets the floor at the scene
floor plus the ground offset, applies uniform scale by the metric scale, and
rotates 180° about X when `flipY` is set. The splat and the collider are both
children of this group, so the collider wireframe lines up with the splat.

These fields are optional in the params schema, so worlds stored earlier stay
valid; they read as scale 1, offset 0 and flip on.

**Source of the convention.** The World API reference could not be read, because
docs.worldlabs.ai is blocked from the build container. The convention comes from
two public integrations: image-blaster's `SplatRenderer`/`WorldCollider`
(three.js and Spark: group `position=[0, ground_plane_offset, 0]`,
`rotation=[π,0,0]`, `scale=metric_scale_factor`) and Mixar's Blender importer
(180° about X for Marble SPZ). Check it against a real World API world when the
key is set.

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
- **Claude Design prompt 5 artboards.** These need the owner's Design project.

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

Real World Labs output/placement, a physical phone GPU benchmark and the original
prompt-5 design deliverables still require the separate acceptance evidence
listed above. No paid request or production provisioning was used for this check.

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
