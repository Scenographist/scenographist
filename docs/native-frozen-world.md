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

This version's scope is the authored native composition. The existing publication ZIP and v1 receipt path remain available. Full mixed-scene assets, released textures, cameras, lights, scores, CPU/GPU renderer adoption and nominated-device measurements require their own integration and verification. The analytical starter geometry is authored and unreviewed.

## Studio preview

In Blockout, open Native assets to place a panel, frame or platform, edit numeric dimensions, or add a linked instance. Semantic part controls apply to one instance. Create a take, then open Native assets and select **Preview current frozen take**. Studio fetches summaries and loads the cell closest to the current camera target. The frozen object selector can navigate to an unloaded object's bounds. It requests mesh data only through the owning take, keeps shared meshes through cell transitions, and releases obsolete resources on exit. The preview sets a two-request and 16 MiB mesh-payload budget. The reported budget measures mesh payload bytes. GPU memory and time to first editable frame require separate instrumented measurements.
