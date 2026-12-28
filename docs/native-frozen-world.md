# Native composition and frozen world inputs

Save the version 1 `native-composition` scene setting through the existing scene operations endpoint. A new composition starts at revision zero. An edit sends the current scene revision and increments the composition revision by one. The same operation saves definitions, parent-relative instances, stable feature IDs, material overrides and semantic part labels or locks. The scene transaction refuses stale edits, invalid ancestry, dangling palette references and edits to locked geometry. Take snapshots keep the editable inputs.

## Preview composition regeneration

Send `POST /api/scenes/{id}/native-composition/preview` as the scene owner. The body contains the current scene `baseRevision` and the complete proposed `composition` with its revision incremented by one. The preview uses the saved palette and validates the proposal without advancing the scene revision.

The `diff` identifies changed definitions and affected instances by ID. Modified instances include their before and after parent, definition and column-major world matrix, along with retained material overrides. Added and removed instances have separate ID lists. If a removed member carries a material override or part edit, the diff lists it and sets `applicable` to `false`. To apply that removal, first reassign or clear the affected edits in a saved revision, then preview the new proposal.

A stale scene or composition returns HTTP 409. An invalid composition, such as a cyclic reparent or an edit under a locked destination, returns HTTP 422. Apply an accepted proposal with the existing `set scene setting` operation at the previewed `baseRevision`. The write checks the revision and composition again.

### In Studio

**Blockout → Native assets** makes linked copies and simple groups. A copy shares its definition with the original and keeps its own placement, part names and materials. Grouping, and taking an object out of a group, keep every object where it stands. Moving a group moves its contents.

Changing the size of a shape that has linked copies opens a preview from the route above: how many objects change and which materials stay local. Nothing is saved until **Apply**. **Only this one** gives that copy its own definition. It is off for a copy with its own part names or materials, because those belong to feature IDs of the shared definition. If the scene moves on while the preview is open, the same change is previewed again on top of the newer composition.

Studio's Undo does not cover native composition edits yet. Save a take first to be able to go back. To roll these controls back, revert their commit: they write the existing version 1 setting, so saved scenes stay readable.

## Seal and read a native take

Create a regular take, then use these owner-scoped endpoints.

| Method and suffix under `/api/takes/{id}/native-world/v1` | Result |
| --- | --- |
| POST with an empty object, or `{ "proxies": [objectId] }` | Seal the saved native composition if there is one, the other scene objects with their files, and the optional playback score. Stores canonical recipe, GLB and score files by SHA-256, then writes the immutable manifest conditionally. Replays read the same seal. |
| GET | Read the manifest and its digest. |
| GET `/files/{sha256}` | Read a listed recipe, GLB or score after checking its frozen length and SHA-256. |
| GET `/score` | Read the verified score and its take digest. A manifest without a score returns a virtual empty v2 score with `source: "legacy"`. |
| GET `/compiled` | Verify the canonical manifest and every input, then derive deterministic JSON with a digest ETag. |
| GET `/cells` | Derive fixed 16 m × 16 m cells from the frozen instance bounds without reading detail files. The asset key is the mesh digest for the same take's authorized file route. |

The manifest identifies its source project, scene, take and scene revision, uses `SOURCE_FRAME`, pins the evaluator, and separates definitions and instances. Each definition records recipe and mesh SHA-256, byte counts, feature and parent IDs, material slots, local bounds and authored provenance. Each instance retains its local pose, ancestry and per-feature edits. The compiled format adds the resolved column-major world matrix, the mesh reference and per-instance material bindings, and derives centered frame opening corners from frozen recipe dimensions. It keeps the manifest digest and has no update route. [Its field specification](native-compiled-take.md) lists every field and its source. The server creates the derived artifact conditionally under the source digest. A corrupted artifact fails validation. After deleting the derived artifact from storage, recompilation from the same verified inputs yields the same bytes.

Cell summaries share one mesh digest across linked instances. Bounds use transformed box corners and half-open cell ownership. Cross-cell summaries repeat the stable object ID, and the manifest lists the asset once. Requests outside the supported cell budget fail with a reason. Actual asset fetches remain scoped to the authorized take.

New seals with film cameras or stage lighting also include `cameraLighting` in the hashed manifest and compiled projection. Each definition records its stable scene object ID, visibility and authored absolute pose in `SOURCE_FRAME`. Film cameras carry the original lens and sensor settings. Stage fixtures carry their authored settings and link to a lighting position by ID when mounted. Compilation checks that every mounting reference resolves. These definitions describe the authored scene and carry no measured light output or renderer-specific exposure. Seals without camera or lighting definitions omit the field, so historical geometry-only manifests and projections remain readable byte for byte.

The optional score entry records the score version, tick rate, byte length and file digest. Score v1 keeps 705,600,000 ticks per second, and v2 uses 48,000. Sealing reads the take snapshot and checks its object, zone, stop, light, camera and media references. Native instance IDs also resolve as object targets. Invalid scores and missing targets prevent a new seal. Existing manifests keep their original bytes and digest. The `/score` response gives consumers the decoded score and the manifest digest to use with the playback engine.

### Uploaded and generated files

A new seal also lists every other scene object under `scene`: pose, kind, params, material and collision shapes. A file an object needs is copied once for the project, under its SHA-256, so takes A and B share a mesh they both use. Deleting or replacing the upload afterwards does not change the take. For a GLB the seal also lists each texture inside it with its own digest.

A missing or damaged file, or a GLB that needs a texture outside it, stops the seal with HTTP 422. So does a world without a file, because it is empty, still being made or failed. `details.objects` names each object and the reason, and nothing is copied. The designer can then send the IDs of those objects in `proxies`. Each becomes a box of its saved size, marked `proxy` in the manifest. A sealed take cannot change its boxes; save a new take instead.

One take holds at most 100 files, 512 MiB and 400 textures. The copies count towards the account's storage. Collision shapes are the ones the engine package writes for scene objects. Native parts are not among them: their boxes follow from each feature's `center` and `size` and the instance's `worldMatrix`. Pictures named in scene settings, such as shot thumbnails, are not copied.

A scene without native parts can be sealed too. Its manifest has an empty composition with the ID `no-native-parts`, and `/cells` answers HTTP 422 because there is nothing to divide. A take with only cameras or lights can be sealed. A take with no objects at all is refused with HTTP 422.

This version covers authored native compositions, scene objects and their files, camera and lighting definitions, and the optional playback score. The existing publication ZIP and v1 receipt path remain available. Material textures outside a mesh, Studio authoring, CPU/GPU renderer adoption, live viewport cell attachment and nominated-device measurements require their own integration and verification. The analytical starter geometry is authored and unreviewed.

## What a take keeps, in Takes

Select a saved take and open **Preview frozen cells**, or **What this take keeps** when the scene has no native parts. Opening it seals the take if that has not been done. It then lists, in words:

- **Files kept:** native shapes, objects with an uploaded or generated file, and the playback score. Their bytes are stored with the take.
- **Sizes and settings kept, no file needed:** objects drawn from their kind and size, cameras and lights.
- **Only a record kept, the source is in another program:** elements placed from Speckle. The take has their box and source ID, not their geometry.
- **Frozen as boxes, without their files:** objects whose file could not be used, after the designer chose a box.
- **Not in this frozen take:** objects or a score that the take was saved with but its seal does not hold. This happens in takes sealed before the seal covered them, and for a part whose parent mesh is not kept.

An object whose file is missing or damaged is named before anything is sealed. Looking at a take does not change the scene.

## Frozen cell preview in Takes

Select a saved take with a native composition and open **Preview frozen cells**. The preview prepares the immutable manifest on first use and then asks for detail near its own camera target. Meshes come through the authorized take endpoint with two concurrent requests and a 16 MiB mesh-payload budget. Shared meshes stay resident across adjacent cells that still need them.

Tab through the disclosure to **Frozen object**. Use the arrow keys or touch to select an object by its stable ID. The camera can move to its summary while the mesh is unavailable. **Bounds only** means measurements are pending verified mesh data. The preview never offers measuring or editing controls. **Retry cell detail** retries failed meshes and returns focus to the object selector. After a graphics reset, use **Restart 3D view** to return to the same frozen revision, selection and camera. Both actions stay inside Takes. Close the disclosure to return to the take list.

- The selected Gallery panel stays available as a bounds-only proxy while its detail request has failed. [Phone, 390 × 844](evidence/frozen-cell-recovery/phone.png)
- The same selection remains after retry restores both meshes in the cell. [Desktop, 1440 × 900](evidence/frozen-cell-recovery/desktop.png)
- The Chromium fixture took 3,623 ms from opening the disclosure to an enabled object selector. It recorded three mesh requests and 10,568 delivered payload bytes before the injected graphics reset. This is one local run of a read-only preview. [Measurement receipt](evidence/frozen-cell-recovery/measurements.json)
