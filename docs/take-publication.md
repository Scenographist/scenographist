# Frozen-take publication, v1 (#145)

A one-way, versioned hand-off of a **take** (#10) to a receiving editor. It is
an offline contract and a local mock receiver only. This change adds **no**
route, connector, token kind, UI or editor add-on, and it does **not** satisfy
#145's acceptance. That still needs a named editor and version, and readback
evidence from it (see [Acceptance procedure](#real-editor-acceptance-procedure)).

| Piece | Where |
| --- | --- |
| Contract, digest, mock receiver (pure, editor neutral) | `shared/export/take-publication.ts` |
| Publisher: manifest and files from a frozen take | `worker/services/export/take-publication.ts` |
| Synthetic fixture | `tests/fixtures/publication/frozen-take.json` |
| Tests | `worker/test/take-publication.test.ts` |
| Local file drop for an editor run | `npx tsx scripts/receiving/publication-fixture.ts <out>` |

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
(`Math.pow`). workerd and Node differ by one ulp in one such value for the
fixture, so the GLB bytes, and therefore the digest, differ between them. The
test pins the workerd digest
(`6478083031a43eade6d9b6dbaa1af29461b4cf113d007940e9b83997b2e94d86`); the Node
script prints another. This never breaks a delivery, because a receiver hashes
the bytes it was given and never regenerates them. A future server-side
publisher must hash the bytes it stores, not a re-render.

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
| MCP | `POST /api/mcp` (#142) has **no** publish tool; the test checks `MCP_TOOL_NAMES` | An editor MCP server (Unreal's, Unity's, a community Blender add-on) is a separate local process the agent configures on its own |
| Secrets | None in the manifest; the test checks there is no URL, token or bearer text | Its own, never sent to Scenographist |

A receiver refuses a delivery that names its own endpoint as the publisher
(`endpoint_conflict`), and refuses to run with the publisher's endpoint id as
its own. Publication is one way: the receiver's result is a proposal, and
nothing flows back into the scene. Any receipt the editor side records is
kept on the editor side until a separately approved route exists.

## Operator interaction (intended; not built)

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

Step 3's route, storage and UI, and any editor add-on, are a separate change
that needs owner approval. They add a live route.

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
repeat delivery returns the identical hand-off and digest as `unchanged`.

## Real-editor acceptance procedure

This is open. Blender is approved as a *receiver* for #144/#148 only, and that
does not extend to #145.

**Owner inputs still needed:**

1. The editor and exact version, for example Blender 5.3.1 (the `bpy` wheel
   CI already uses), or an Unreal version on a machine you provide.
2. File drop or add-on. If an add-on, which one, and whether it may run an
   editor MCP server. The default is a file drop with no editor MCP.
3. Whether the readback screenshots may be public. They show only the
   synthetic fixture, but #145 asks that private work stay out of the repo.

**Minimum procedure, once those are named:**

1. Generate the drop:
   `npx tsx scripts/receiving/publication-fixture.ts out/pub`.
   Check that `publication.json` passes `receivePublication` (the script
   refuses otherwise).
2. In the named editor, import `out/pub/files/engine/scene.glb` with the
   editor's own importer, defaults only.
3. Read back each imported node with its `extras.id` (glTF custom
   properties): world location, XYZ rotation, scale and material name. Write
   one JSON record per object. #174's `scripts/receiving/blender_readback.py`
   is the pattern.
4. Compare each record with the matching step of `handoff-z-up.json` (or
   `handoff-y-up.json` for a Y-up editor). Use 1 mm for location, 0.01° for
   rotation (compare matrices, not Euler triples, to avoid aliasing) and
   1e-4 for scale. The material bound to each object must be the one named by
   `materialId`. The proxy statue must be visibly a box and must not be
   reported as exact.
5. Negative controls. Drop a copy with one flipped GLB byte, and one with
   `materials.json` removed. Both must be refused before import, with
   `file_hash_mismatch` and `missing_file`.
6. Record the editor name, version and build, the importer and its version,
   the OS, the publication id, the digest, the per-object results and the
   screenshots. Keep the screenshots outside the public repo if the owner
   says so. Only then may a receipt carry `target: { application, version }`.
