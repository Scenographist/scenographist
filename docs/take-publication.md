# Frozen-take publication, v1 (#145)

A one-way, versioned hand-off of a **take** (#10) to a receiving editor: a
contract, a local mock receiver and, since #316, an authenticated server-side
Publish ([Publish route](#publish-route-316)). It adds **no** connector, token
kind, UI, MCP tool or editor add-on. #145's measurable acceptance
(transforms and material assignments in the named editor and version) is
recorded under [Acceptance](#acceptance-blender-531-local-file-drop-10-december).

| Piece | Where |
| --- | --- |
| Contract, digest, mock receiver (pure, editor neutral) | `shared/export/take-publication.ts` |
| Publisher: manifest and files from a frozen take | `worker/services/export/take-publication.ts` |
| Synthetic fixtures | `tests/fixtures/publication/frozen-take.json`, `variants.json` |
| Tests | `worker/test/take-publication.test.ts`, `take-publication-retry.test.ts` |
| Publish route, storage and receipt (#316) | `worker/routes/publications.ts`, `worker/services/take-publish.ts`, `migrations/0022_take_publications.sql`, `worker/test/take-publish.test.ts` |
| Local file drop for an editor run | `npx tsx scripts/receiving/publication-fixture.ts <out> [fixture]` |
| Independent readback (pygltflib) and comparison | `bash scripts/receiving/run_publication.sh <out>`, `check_publication.py` |

## What a publication is

`scenographist.take-publication/v1` is a manifest plus the files it lists.

- **Source.** `projectId`, `sceneId`, `takeId`, `takeNumber`, `takeName`,
  `sceneRevision` (the revision frozen into the take) and `frozenAt`. It is
  built from the take's stored snapshot. The publisher refuses a snapshot
  whose revision is not the take's, so live edits made after the freeze never
  enter it.
- **Frame.** Metres, Y up, right handed. Rotation is in degrees, XYZ order:
  R = Rz · Ry · Rx, as `rotationMatrix` in the export writers computes it. Size
  is full extents, with width along X, height along Y and depth along Z.
- **Objects.** Each drawn object (visible, not a part or a world): `id`, `name`,
  `kind`, `position_m`, `rotation_deg`, `size_m`, `materialId` (palette id or
  null), `layoutNode` (its node index in `engine/scene.glb`, whose
  `extras.id` is the same id) and `fidelity`. A generated or captured mesh
  (`assetRef` set) or any non-exact provenance is `visual_only`: a proxy box.
- **Materials.** The palette entries actually used: `id`, `name`, `color`,
  `roughness`, `metalness`.
- **Files.** `path`, `writer`, `fidelity`, `bytes` and `sha256` for each
  delivered file. v1 delivers the bytes the existing writers already produce,
  unchanged:
  - `engine/scene.glb` from `writeLayoutGlb`;
  - `materials.json` from `materialManifest`, the same bytes the
    `scene-materials` contributor writes.

  The writers, MVR, AV CSV, readiness UI and package manifests are not
  modified. The generated mesh behind `assetRef` is not delivered in v1.
- **Digest.** The digest is the SHA-256 of the canonical JSON of the manifest
  (keys sorted, `-0` written as `0`). The publication id is `pub_` followed by
  the digest's first 24 hex digits. The same take publishes the same id.

Identity travels in the manifest and in the GLB node `extras.id`, not in USD
attributes. #174 found that Blender's USD import drops `scenographist:*`
attributes.

### Runtime note

The layout GLB writes each material colour through `linearColor`
(`Math.pow`). For `frozen-take.json`, workerd and Node differ by one ulp in
**two** values: oak's linear green (`0.162029375639111` against
`0.16202937563911096`) and steel's linear blue (`0.38132601143253014` against
`0.3813260114325301`). Everything else is byte-identical, including the binary
chunk. So the GLB bytes, and therefore the digest, differ:

| Runtime | `engine/scene.glb` SHA-256 | Manifest digest |
| --- | --- | --- |
| workerd (tests, production) | not pinned separately | `6478083031a43eade6d9b6dbaa1af29461b4cf113d007940e9b83997b2e94d86` |
| Node 22 (`publication-fixture.ts`) | `861bb7b1a8949374b028b42de164908495d7257152b2783167587dd6054653cf` | `45d40fdc8bd1cdc8387983a043775b002e17742e29bfed879a80ebefe6879808` |

`worker/test/take-publication-retry.test.ts` reproduces the Node bytes in
workerd by setting those two values and repacking with `packGlb`. It gets
exactly the Node hash, and sealing them as stored bytes gives exactly the Node
digest. A receiver hashes the bytes it was given and never regenerates them,
so the difference never breaks a delivery; it only matters to a retry (below).
The placements are identical: the difference is a preview colour.

## Where the bytes persist, and retries

**The persistence boundary today is the export package.**
- `export_packages.snapshot` holds the frozen scene.
- Each `export_files` row has its `r2_key`, `status` and `size_bytes`.
- The R2 object under `users/{userId}/exports/{packageId}/` holds the bytes,
  written once by the queue consumer (`worker/services/export/handler.ts`).
- No row stores a file's hash.
- A redelivered message for a file still `running` renders again from the
  frozen snapshot. With #197's conditional write (`onlyIf: { etagDoesNotMatch: "*" }`)
  that render no longer replaces a stored object: the first
  complete object wins, and `size_bytes` records its stored length. Before
  that, a crash between the put and the status update let the redelivery
  overwrite the file and the ZIP. `worker/test/export-stored-bytes.test.ts`
  shows both the overwrite on the old code and the fix, and that the #145 seal
  over the surviving R2 bytes gives the stored digest.

**Exporting the same take again gives the same publication.**
`run_stored_publication.sh` exports take A a second time, after the live scene
has changed and take B is frozen. That second export is a new package, but it
has:
- the same take id, number and revision;
- the same four files and the same ZIP bytes;
- the same sealed publication id and digest;
- the same local receipt, with `target: null`.

What exists today for a user:
- **An API call only.** A take-scoped engine export is
  `POST /api/scenes/:id/exports` with `options.takeId`. The Export dialog sends
  no `takeId`. A connector can set `options.takeId` in `create_export`
  (#1287); no connector tool publishes.
- **Publish, an API call only (#316).** `POST /api/takes/:id/publication` seals
  that export's stored files ([Publish route](#publish-route-316)). There is no
  button yet.

The hand-off, now built, once a take's files are stored:
1. reads the stored objects from R2;
2. seals them with `publishFrozenTake(take, snapshot, stored)` (the third
   argument hashes the given bytes and renders nothing);
3. stores the manifest and digest once;
4. records the Connect receipt.

A retry after an interrupted delivery resends that stored publication and
those stored bytes. It never re-renders and never re-seals.

What the tests show at that boundary:

| Retry | Receiver result |
| --- | --- |
| Part of the files (delivery cut off) | `missing_file`; nothing recorded |
| A GLB truncated mid-transfer | `file_hash_mismatch`; nothing recorded |
| The stored publication and bytes | `proposed` with the original id; a repeat is `unchanged` |
| Re-rendered elsewhere (Node bytes), stored manifest | `file_hash_mismatch` |
| Re-rendered and re-sealed | A different publication id, `proposed` with `sameTakeAs` naming the first. The operator decides; the right retry was the stored one |

## Connect directory view

`publicationExchangeReceipt` maps a publication onto the #141 Connect v1
`ExchangeReceipt` without changing that contract. The mapping uses connector
`frozen-takes`, direction `out`, `source.system: "scenographist-take"`, a
`versionId` equal to the take id, the take's project and scene as scope, and
`revision: null`. **`target` stays `null`.** Only real evidence from a named
editor and version may set it. The test checks this against
`docs/contracts/connect.v1.fixture.json`, whose `frozenTake.receipt` shows the
verified shape.

## Two endpoints, kept apart

| | Scenographist | Receiving editor |
| --- | --- | --- |
| Endpoint id in the contract | `scenographist-export` (manifest `publisher.endpoint`) | Anything else, chosen by the receiver (`ReceiverConfig.endpoint`) |
| Role | Freezes and publishes; never reads the editor | Checks and proposes; never writes back |
| MCP | `POST /api/mcp` (#142) has **no** publish tool; the test checks `MCP_TOOL_NAMES`. [Three tools](#connector-tools-1127) read a publication and confirm an import | An editor MCP server (Unreal's, Unity's, a community Blender add-on) is a separate local process the agent configures on its own |
| Secrets | None in the manifest; the test checks there is no URL, token or bearer text | Its own, never sent to Scenographist |

A receiver refuses a delivery that names its own endpoint as the publisher
(`endpoint_conflict`), and refuses to run with the publisher's endpoint id as
its own. Publication is one way: the receiver's result is a proposal, and
nothing flows back into the scene. Any receipt the editor side records is
kept on the editor side until a separately approved route exists.

## Publish route (#316)

Owner only. Another user's take, or an unpublished one, is a 404.

| Request | Answer |
| --- | --- |
| `POST /api/takes/:id/publication` | **201** `applied` the first time; **200** `unchanged` after that, with the stored publication |
| `GET /api/takes/:id/publication` | The stored publication: id, digest, manifest, receipt, file links |
| `GET /api/takes/:id/publication/preview` | What Publish would seal, read before anything is written: source, frame, files, objects (proxies marked `visual_only`), materials, the finished package or the one still running, any stored publication, and why Publish cannot run yet (`blocked`) |
| `GET /api/takes/:id/publication/files/<path>` | One published file, as stored |
| `GET /api/takes/:id/publication/archive` | The drop: `publication.json`, `receipt.json`, `files/<path>` (the layout `check_publication.py` reads) |

**Inputs.** The take's newest finished, uncancelled engine package
(`POST /api/scenes/:id/exports` with `options.takeId`). Publish reads that
package's stored R2 objects for the paths the take publishes (`engine/scene.glb`,
and `materials.json` when the take has materials). It never renders.

**Refusals (409, nothing recorded or stored):**
- the take has no such package, including one still queued or cancelled:
  "Export the take (engine) first";
- a listed file is not stored, or no longer matches its recorded size: the
  message names the file and the package.

**Stored once.** The bytes and `publication.json` are copied under
`users/{userId}/publications/{publicationId}/`. One `take_publications` row,
keyed by take, holds the manifest, digest, source package and the one
`frozen-takes` receipt, written with `INSERT OR IGNORE`. So:
- a second publish, or a concurrent one, reports the stored row as `unchanged`;
- after live edits, a new package, or lost package bytes, Publish still serves
  the first stored publication;
- the archive's time is the publication's own, so a retried download is the
  same bytes.

**Receipt.** Connector `frozen-takes`, `connectionId` `frozen-takes:<scene id>`,
`status: "applied"` and **`target: null`**. Naming a receiving application in
`target` needs a rule the owner has not approved. `target: null` appears in
three places, all read from the one stored row: `receipt.target` in the POST
and GET answers, and `receipt.json` in the archive. No screen shows a receipt
yet.

**Readiness is untouched.** Publish neither reads nor changes the package's
readiness. A warning such as #317's unplaced world stays on the export
package, and the published files are only the take's `engine/scene.glb` and
`materials.json`.

**Reads write nothing.** The GET view, a file, the archive and its HEAD read
the stored row and objects. They never re-seal, re-render or record a receipt.

**Rollback.** The table and the published objects stay as they are, whatever
is rolled back. To withdraw the action but keep receipts readable, remove only
`POST /api/takes/:id/publication` (and, once built, the Takes button); the GET
routes keep serving the stored rows. Rolling the whole Worker back to a
version without this change also hides the GET routes. The rows and objects
come back unchanged on redeploy, and no migration needs reverting.

**In the app:** Takes → a take's **Publish…** opens the confirm sheet
(`client/src/components/takes/publish-take.tsx`, steps 1–3 below).

**Not built:** any editor add-on or live hand-off.

## Connector tools (#1127)

Three tools on `/api/mcp`, all behind the `export` permission:

- `list_publications { sceneId? }`: published takes the connection can reach.
- `get_publication { takeId }`: the stored manifest and digest, with a
  ten-minute link to this publication's archive only
  ([Download links](mcp.md#tools)).
- `acknowledge_publication { takeId, publicationId, digest }`: the receiving
  tool says it imported the publication. Both values must match the stored
  ones; otherwise it is refused with 409 and nothing is recorded.

An acknowledgement is stored in `publication_acknowledgements` as a Connect
`ExchangeReceipt` built by `publicationExchangeReceipt`, with the connection's
id as `connectionId`. There is one per connection and publication; a repeat
answers `unchanged` with the first receipt. The owner reads them as
`acknowledgements` in `GET /api/takes/:id/publication`. No screen shows them yet.

An acknowledgement is what the tool said. It does not prove the import.

**`target` stays `null` here too.** `approvedReceiptTarget` in
`worker/services/take-publish.ts` is the only thing that may fill it, and it
returns null because the owner has approved no rule. The name a connection
gives itself is not used.

**Evidence:**
- `worker/test/take-publish.test.ts`:
  - the refusals, including a queued or cancelled package, with nothing written;
  - byte equality with the package;
  - reads (view, file, archive, HEAD) that write nothing;
  - the preview: blocked with the next step, a queued package named, then a
    finished package, and the same objects, materials and paths Publish seals;
  - unchanged on repeat with no R2 write;
  - retry after live edits and lost package bytes;
  - an interrupted download;
  - a concurrent pair;
  - another user.
- `run_stored_publication.sh --blender` publishes take A through the route
  after the live edits and take B. It checks the route's drop with
  pygltflib and Blender 5.3.1, and requires the same publication id the host
  sealed from take A's stored bytes.
- `scripts/receiving/stored_drop.py` reads that run's drop before anything else
  does, and stops with nothing unpacked when (#490):
  - a ZIP holds one path twice (`duplicate_zip_entry`), or a path that is not
    plain and relative (`unsafe_zip_path`);
  - a package's file list or the published manifest's `files` lists one path
    twice (`duplicate_manifest_row`);
  - a JSON object names one member twice (`duplicate_json_key`): the drop
    itself, each take's `engine/manifest.json`, and the published
    `publication.json` and `receipt.json`. A document that its ZIP holds twice
    is reported as the duplicate entry and not read.

  It then joins the ids (#491), reporting `identity_mismatch: <field>`.
  Each published payload must also match the stored file in the named export,
  byte for byte, with a matching manifest size and digest. The checker writes
  the receiver drop after all these checks pass. Reverting the checker affects
  offline verification only.

  The identity checks cover:
  - each take's package, every download link, snapshot and
    `engine/manifest.json` against that take's row; a take without
    `engine/manifest.json` fails;
  - across takes: one scene and project, take B another take than A, and no
    two of the three exports sharing a package id;
  - the route's `receipt.json` and the manifest's `source` against take A's
    row, the snapshot's project and scene, and the signed-in owner;
  - both publication ids the route answered against the archive's
    `publication.json`, and the sealed package against take A's packages;
  - the receipt's `revision`, `error` and `target` null, as
    `publicationExchangeReceipt` writes them, and its `at` a timestamp with an
    offset, not before the take was frozen.

  Values must agree as JSON values (`2.0` is not `2`), and an absent member
  agrees with nothing, another absent member included.

  Generated ids are still never compared with fixed values. The manifest
  digest, the file hashes and the Blender import stay in
  `check_publication.py`, unchanged.
- `scripts/receiving/test_stored_drop.py` runs in the same script, on that
  run's drop. It builds 175 altered copies (32 duplicate ZIP entries, 14
  duplicate rows, 14 with both, 6 duplicate JSON members, 15 unsafe paths, 92
  identity mismatches, 2 with the two reply ids differing) and requires each
  to be refused for its named reason only, the #490 ones with no file
  written, with three controls that must pass and three earlier failures that
  must keep their own message. `--tally` against the checker at `c629d6e`:
  it accepted 165. It stopped on 8 unsafe paths, none for being unsafe (6 in
  take ZIPs as files not listed, after writing them, `../escape.txt` outside
  the take's folder; 2 with a Python error), and already refused the 2
  differing reply ids, without saying which reply left the archive.
  Not checked: an entry present in the ZIP's local headers but absent from
  its central directory, and paths that differ only by letter case. No field
  in the drop is 0 or 1, so `true` against a number is not among the copies.

## Operator interaction

1. In Takes, the operator picks a take, never "latest" or the live scene, and
   chooses **Publish to editor**.
2. Scenographist shows the source (take number, name and scene revision), the
   frame and units, the object and material counts, and every proxy by name,
   before anything is written.
3. The operator confirms. The publication is a file drop (a ZIP of
   `publication.json` and `files/`) or, if approved, a hand-off to an editor
   add-on. The Connect directory records one `frozen-takes` receipt.
4. In the editor, the receiver checks the drop and shows its proposal:
   objects to place, proxies to place as labelled boxes, and materials to bind
   by id. The operator applies it there. Re-dropping the same publication is
   reported as **unchanged**.

Steps 1–3 are built. In Takes, **Publish…** on a take row opens a sheet
under that take. It reads `GET /api/takes/:id/publication/preview` and shows:
- the source (take number, name, scene revision, freeze time);
- the frame in words;
- the files;
- the object count, split into exact and proxies, with every proxy by name;
- the materials;
- "Receiving application: None named".

Nothing is written until the operator confirms.
- **No finished engine package:** Publish is off, and the sheet gives the next
  step and offers **Export Take N (engine)**. While that export is queued or
  running, the sheet checks again every 2 s and turns Publish on when it
  finishes.
- **Confirm:** reports "Published Take N as pub_…", or "Unchanged" on a later
  click, and offers **Download file drop** (the archive).
- **Refusal:** shown with the server's next step; the sheet stays open.

Step 4 belongs to the editor, and no editor add-on is built.

## Mock receiver

`receivePublication(delivery, { endpoint, projectId, frame }, ledger)` runs its
checks in this order and stops at the first refusal:

| Check | Refusal |
| --- | --- |
| `contract` is v1 | `unsupported_contract` |
| Publisher and receiver endpoints differ | `endpoint_conflict` |
| Every required field is present and well formed; material ids resolve; `engine/scene.glb` is listed | `missing_manifest_data`, naming the fields |
| The manifest hashes to the given digest and id | `digest_mismatch` |
| The project is the receiver's one project | `not_owner` (the #141 code) |
| Every listed file is delivered, and nothing else | `missing_file`, `unexpected_file` |
| Each file's size and SHA-256 match | `file_hash_mismatch` |
| No asset-backed object is labelled exact; a layout holding proxies is not labelled exact | `proxy_inconsistent` |

On success it proposes a deterministic **hand-off**: one step per object in
layout-node order. A step's action is `place` for exact geometry and
`place_proxy` for a proxy. It carries the location, XYZ Euler in degrees, the
scale and the `materialId`, plus a `blocked` list of the proxies and
`liveSceneRead: false`. Frames are generic:

- `y-up-right` copies the manifest unchanged.
- `z-up-right` maps (x, y, z) to (x, −z, y), as #174 did for Blender. Rotation
  is C·R·Cᵀ re-expressed as XYZ Euler, and the scale is (width, depth, height).

Values are rounded to 1e-9. The ledger keys on project and publication id. A
repeat delivery returns the identical hand-off and digest as `unchanged`. The
ledger also remembers the first publication accepted for each project, take
and revision. A different publication of the same take and revision is still
proposed, but carries `sameTakeAs` with the first id.

## Independent readback

`bash scripts/receiving/run_publication.sh <out>` runs offline, with no editor
(CI job `publication-readback`). For each fixture
(`tests/fixtures/publication/frozen-take.json` and `variants.json`), it
writes the file drop and runs `scripts/receiving/check_publication.py`. The
checker uses no Scenographist code:

- **Expectations** come from the fixture's frozen take: drawn objects,
  R = Rz·Ry·Rx, extents as scale, and the palette, with sRGB converted to
  linear.
- **What came back** is read from `engine/scene.glb` with `pygltflib` 1.16.5,
  the parser `export-parsers` pins.
- **Integrity:** it recomputes the manifest's canonical digest (numbers
  formatted as ECMAScript does), the publication id, and each file's size and
  SHA-256.
- **Output:** each comparison JSON lists, per object, the expected and
  returned id, location, rotation matrix, scale, material and proxy flag, plus
  every discrepancy. Tolerances are 1 mm, 0.01° (the angle between the
  rotations, not Euler triples), 1e-4 for scale and 1e-6 for linear colour.
  The angle is atan2(sin, cos) of the relative rotation. Before that it was the
  arccosine of the trace, which turns the ~1e-7 float32 noise of a
  receiver's stored matrices into up to 0.02°. Blender's first readback
  therefore failed four objects that are correct to 0.00001°.

| Run | What it checks |
| --- | --- |
| GLB, Y up and Z up, `--self-test` | No discrepancy. Swapped materials on the same-size twins, a 2 mm move, a 0.1° turn, a missing node and a flipped byte are each caught |
| `--returned handoff-*.json` | The mock receiver's plan matches the independent expectation |
| `--expect live --negative` | Built from the scene as edited after the freeze, it must disagree: the moved and resized chair, the swapped bindings, the 10° turn and the added riser |
| `--blender`: `blender_publication_readback.py`, then `--returned`, Z up, `--self-test` | The #148 receiver (bpy 5.3.1, local file import, default glTF options) places the same objects with the same materials. The material is read per face, from each polygon's slot. An object whose faces carry more than one material, or none, is returned as a list and flagged |

`variants.json` covers what `frozen-take.json` and #174 do not:
- two same-size, same-name chairs told apart only by id and material;
- a panel with nonuniform scale and rotation about all three axes;
- a proxy marked only by `visual only` provenance, with no asset;
- a live edit after the freeze that swaps the twins' materials.

## Receiver evidence: Blender 5.3.1 (#148), 9 December

Record: [`receiving/2026-12-09-publication-blender.json`](receiving/2026-12-09-publication-blender.json).
Blender 5.3.1, `bpy` build `6dba84d904e6`, imported each drop's
`engine/scene.glb` with its default glTF options, from a local file. It
returned **0 discrepancies** in each of three runs:

| Drop | Objects | Worst returned against expected |
| --- | --- | --- |
| `frozen-take.json`, Node render | oak chair (rotated Y 30°, Z 10°; 0.9 × 1.2 × 0.9), steel plinth, steel statue proxy | 2e-8 m; under 0.00001°; scale 1e-7 |
| `variants.json`, Node render | oak and steel same-size twins; felt panel with nonuniform scale (0.4 × 0.08 × 2.2) at X 20°, Y −35°, Z 50°; scan proxy | 2e-8 m; 0.00001°; scale 1e-7 |
| Stored retrieval (`run_stored_publication.sh`): two frozen takes' engine packages, rendered in workerd, stored in R2, downloaded through `GET /api/exports/:id/archive`, then sealed | A: oak chair (same rotation and size), steel plinth, felt panel at X 20°/Y −35°/Z 50°. B: materials swapped, panel at Z 60°, a riser added | 0 discrepant in both; digest, file hashes and ZIP-to-file-list verified |

- **Faces.** Every one of each object's 12 triangles carries the object's
  frozen material.
- **Proxies.** Both proxies come back as proxies.
- **Two materials.** In Scenographist, a material is bound per object. The
  take's two materials are therefore on two objects, and on one object only
  if it is split into parts.
- **Where the first discrepancy was.** The pygltflib readback of the same
  bytes shows the writer is exact (0° to the expected rotation), so the
  checker's angle metric was the only discrepancy (above). There is neither
  a writer nor a receiver defect.
- **Stored retrieval, reproducibly.** Run
  `bash scripts/receiving/run_stored_publication.sh <out> [--blender]`
  (CI: `publication-readback`, with `--blender`):
  1. `worker/receiver/stored-drop.drop.ts` runs in the local workers pool,
     through `vitest.receiver.config.ts`; the worker suite never includes it.
     It builds an oak chair (rotated, nonuniform), a steel plinth and a felt
     panel rotated about all three axes. It freezes take A and builds its
     engine package through the real routes and queue handler, then reads
     `GET /api/exports/:id` and `GET /api/exports/:id/archive`. Take B
     swaps the chair's and plinth's materials, turns the panel and adds a
     riser. workerd cannot write to the host, so the bytes leave through
     `toMatchFileSnapshot -u` into the gitignored `worker/receiver/.out/`.
  2. `stored_drop.py` reads each ZIP with Python's `zipfile`. Its entries
     must be exactly the listed files, at the listed sizes.
  3. `publication-fixture.ts --stored` seals each take from the retrieved
     bytes, never re-rendering them.
  4. `check_publication.py` and Blender compare transforms and per-face
     materials with the take.

  Generated user, take and package ids change every run. Nothing is pinned
  to them: identity is the scene's own object and material ids, and each
  sealed manifest names its own take. **Negative controls:**
  - take A's file list against take B's ZIP disagrees;
  - take A's sealed manifest with take B's retrieved files is refused with
    "does not match its listed size and SHA-256".

On 9 December this was receiver evidence only. The owner's decision below
makes the same procedure #145's acceptance run.

## Acceptance: Blender 5.3.1, local file drop, 10 December

**Owner decision (10 December):** "#145 screenshot: none; Blender local file
drop accepted."

- **Editor:** Blender 5.3.1, `bpy` build `6dba84d904e6`, the #148 receiver.
- **Method:** a local file drop. Blender's own glTF importer, with default
  options, opens `files/engine/scene.glb` from disk. There is no add-on, no
  editor MCP server and no upload.
- **Screenshots:** none. The dated record and the comparison output are the
  evidence.

Record: [`receiving/2026-12-10-publication-acceptance.json`](receiving/2026-12-10-publication-acceptance.json),
run on `main` `4c5716a` after #278 merged:

| Run | Archive entry imported | Objects | Worst rotation | Worst scale | Materials |
| --- | --- | --- | --- | --- | --- |
| `frozen-take` | `<out>/frozen-take/files/engine/scene.glb`, same SHA-256 as on 9 December | 3, all nonuniform | 4.8e-6° | 8.3e-8 | 3/3 |
| `variants` | `<out>/variants/files/engine/scene.glb`, same SHA-256 | 4, all nonuniform | 7.7e-6° | 7.2e-8 | 4/4 |
| Stored take A | `engine/scene.glb` from `GET /api/exports/:id/archive`, equal to the ZIP entry | 3 | 3.6e-6° | 8.3e-8 | 3/3, 12/12 faces each |
| Stored take B | the same route, after a material swap and a turn | 4 | 1.0e-5° | 8.3e-8 | 4/4, 12/12 faces each |

The tolerances are 1 mm, 0.01° and 1e-4 scale. Every run reports 0
discrepancies.

**Negative controls, all caught.** In each run the self-test catches:
- swapped materials;
- a 2 mm move;
- a 0.1° turn;
- a missing node;
- a flipped GLB byte.

Other drops are refused:
- with `files/materials.json` removed, the drop is refused before import;
- take A's file list against take B's ZIP disagrees;
- take A's manifest with take B's files is refused on size and SHA-256.

Blender is the only **real receiver** evidence. The `pygltflib` readback and
the mock receiver are **parser** evidence.

**Not decided by this acceptance.** These stay with the owner:
- the server-side publisher (route, stored manifest, `frozen-takes` receipt
  row; see [above](#where-the-bytes-persist-and-retries));
- setting a receipt's `target` (still `null`);
- any add-on, other editor or other receiver.

## Real-editor procedure (for another editor or version)

1. Generate the drop and the offline baseline:
   `bash scripts/receiving/run_publication.sh out`. Every comparison must
   report 0 discrepancies, and the live controls must report some.
2. In the named editor, import `out/<fixture>/files/engine/scene.glb` with
   the editor's own importer, defaults only. Do this for both fixtures.
3. Read back each imported object with its `extras.id` (glTF custom
   properties): world location, rotation (matrix, or XYZ Euler in degrees),
   scale, the bound material's name or id, and whether it was imported as a
   placeholder. Use the editor's own frame. Write the JSON list that
   `check_publication.py --returned` documents. #174's
   `scripts/receiving/blender_readback.py` is the pattern for Blender.
4. Compare:
   `python scripts/receiving/check_publication.py out/<fixture> tests/fixtures/publication/<fixture>.json out/<fixture>-editor.json --frame z-up-right --returned readback.json`
   (`y-up-right` for a Y-up editor). The output lists expected against
   returned ids, transforms and materials, and every discrepancy. The proxies
   (statue, scanned column) must be boxes and must not come back as exact.
5. Negative controls. Drop a copy with one flipped GLB byte, and one with
   `materials.json` removed. Both must fail the checker's integrity step
   before import.
6. Record:
   - the editor name, version and build;
   - the importer and its version, and the OS;
   - the publication id and digest, and which runtime rendered them
     (`runtime.json`);
   - the comparison JSON;
   - screenshots only if the owner asks for them (none for Blender 5.3.1).

   A receipt's `target: { application, version }` still needs the
   owner-gated publisher above.
