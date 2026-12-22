# Native composition and frozen world inputs

Save the version 1 `native-composition` scene setting through the existing scene operations endpoint. A new composition starts at revision zero. An edit sends the current scene revision and increments the composition revision by one. The same operation saves definitions, parent-relative instances, stable feature IDs, material overrides and semantic part labels or locks. The scene transaction refuses stale edits, invalid ancestry, dangling palette references and edits to locked geometry. Take snapshots keep the editable inputs.

Create a regular take, then use these owner-scoped endpoints.

| Method and suffix under `/api/takes/{id}/native-world/v1` | Result |
| --- | --- |
| POST with an empty object | Seal the saved native composition. Stores the canonical recipe JSON and GLB files separately by SHA-256, then writes the immutable manifest conditionally. Replays read the same seal. |
| GET | Read the manifest and its digest. |
| GET `/files/{sha256}` | Read a listed recipe or GLB after checking its frozen length and SHA-256. |
| GET `/compiled` | Verify the canonical manifest and every input, then derive deterministic JSON with a digest ETag. |
| GET `/cells` | Derive fixed 16 m × 16 m cells from the frozen instance bounds without reading detail files. The asset key is the mesh digest for the same take's authorized file route. |

The manifest identifies its source project, scene, take and scene revision, uses `SOURCE_FRAME`, pins the evaluator, and separates definitions and instances. Each definition records recipe and mesh SHA-256, byte counts, feature and parent IDs, material slots, local bounds and authored provenance. Each instance retains its local pose, ancestry and per-feature edits. The compiled format adds the resolved column-major world matrix, the mesh reference and per-instance material bindings, and derives centered frame opening corners from frozen recipe dimensions. It keeps the manifest digest and has no update route. The server creates the derived artifact conditionally under the source digest. A corrupted artifact fails validation. After deleting the derived artifact from storage, recompilation from the same verified inputs yields the same bytes.

Cell summaries share one mesh digest across linked instances. Bounds use transformed box corners and half-open cell ownership. Cross-cell summaries repeat the stable object ID, and the manifest lists the asset once. Requests outside the supported cell budget fail with a reason. Actual asset fetches remain scoped to the authorized take.

## Frozen cell preview in Takes

Select a saved take with a native composition and open **Preview frozen cells**. The preview prepares the immutable manifest on first use and then asks for detail near its own camera target. Meshes come through the authorized take endpoint with two concurrent requests and a 16 MiB mesh-payload budget. Shared meshes stay resident across adjacent cells that still need them.

Tab through the disclosure to **Frozen object**. Use the arrow keys or touch to select an object by its stable ID. The camera can move to its summary while the mesh is unavailable. **Bounds only** means measurements are pending verified mesh data. The preview never offers measuring or editing controls. **Retry cell detail** retries failed meshes and returns focus to the object selector. After a graphics reset, use **Restart 3D view** to return to the same frozen revision, selection and camera. Both actions stay inside Takes. Close the disclosure to return to the take list.

- The selected Gallery panel stays available as a bounds-only proxy while its detail request has failed. [Phone, 390 × 844](evidence/frozen-cell-recovery/phone.png)
- The same selection remains after retry restores both meshes in the cell. [Desktop, 1440 × 900](evidence/frozen-cell-recovery/desktop.png)
- The Chromium fixture took 3,623 ms from opening the disclosure to an enabled object selector. It recorded three mesh requests and 10,568 delivered payload bytes before the injected graphics reset. This is one local run of a read-only preview. [Measurement receipt](evidence/frozen-cell-recovery/measurements.json)

The preview covers authored native composition. Full mixed-scene assets, released textures, cameras, lights, scores, eager-load comparisons and nominated-device measurements remain open. The analytical starter geometry is authored and unreviewed.
