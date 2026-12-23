# Speckle read-only import (#143): offline boundary

**Status: not available.**
- `SPECKLE_IMPORT_ENABLED` is `false`.
- There is no route and no live Speckle client.
- Connect still lists Speckle as "Not available yet".

This document fixes how one selected Revit or Rhino model version becomes scene objects. Three modules implement it:

| File | What it does |
| --- | --- |
| `shared/speckle-mapping.ts` | Pure reader and mapping: units, axis, origin offset, source ids, diff |
| `worker/services/speckle-import.ts` | Version-pinned preview and apply, through an injected read client |
| `worker/services/speckle-exchange.ts` | Integration seam with the Connect v1 receipt and preview rules (#141, #217) |

They are checked offline by `worker/test/speckle-import.test.ts` and `worker/test/speckle-exchange.test.ts`. The test data is the authored fixture `docs/contracts/speckle-import.v1.fixture.json` (`speckle-two-versions-synthetic`): a Revit-shaped model in two versions, served by a fake client. **No Speckle account, server, token or paid call was used.**

## What survives the import

| Property | Rule |
| --- | --- |
| **Source id** | The element's host id, as Speckle's `applicationId`: the Revit UniqueId or the Rhino object GUID. Speckle's own `id` is a content hash that changes when the element changes, so it is never used as identity. Each scene object stores `{ connector, model, sourceId, speckleType }` in its params. Its scene id is `spk_` + 24 hex of SHA-256(`host/projectId/modelId` + source id), so it is stable across versions and imports. |
| **Units** | Lengths are converted from the declared Speckle units to metres. Accepted units are `mm`, `cm`, `m`, `km`, `in`, `ft`, `yd`, `mi`, `us_ft` and their spelled-out names. Imperial factors come from `shared/units.ts`. Units are read per object (root → collection → element → mesh), so mixed units convert correctly. `none`, missing root units or any other string is refused (`unsupported_units`, 422), never assumed. The preview shows the root units and factor. |
| **Axis** | Revit and Rhino are right-handed Z-up; scenes are right-handed Y-up. Source (x, y, z) → scene (x, z, −y). This is the inverse of the export side's `toZUp`, and a test proves the round trip. |
| **Origin offset** | The scene position, in metres, of the source origin: scene = C(k·p) + offset. It is a **required** part of the selection, so zero must be stated. It is kept in the preview, the scene setting `connect-speckle` and the plan. It is never zeroed. `sceneToSource` inverts it exactly. |
| **Version** | The scene setting `connect-speckle` records, per model, the applied `versionId`, units, origin offset, scene revision and exchange id. Reopening a scene therefore shows which version it holds and at which revision (`appliedVersion`). |

### Geometry in v1

Each element becomes one locked `source-element` object. Its box is the axis-aligned bounds of the element's display meshes, in the source frame:
- **Axis-aligned elements:** the box equals the element's dimensions. The fixture's walls and columns match to the stated tolerance of **0.5 mm**; positions are kept to 1 µm.
- **Elements rotated in plan:** they get their enclosing box.
- **Meshes:** they are not imported.

The `source-element` kind has `overlap: false`, because venue walls and columns meet at corners. It keeps `bounds: true`, so an import that falls outside the scene is refused (`scene_violation`).

### What is skipped (listed in the plan, not refused)

- Elements without an `applicationId` (`no_source_id`).
- Elements whose display value has no mesh, such as Brep-only shapes (`no_display_mesh`).

## Input limits

| Limit | Value | Refusal |
| --- | --- | --- |
| Objects in a version's closure | 20,000 | `too_large` 413 |
| Importable elements | 400 (the scene budget is 500) | `too_large` 413 |
| Vertex coordinates across meshes | 3,000,000 | `too_large` 413 |
| Collection depth | 16 | `too_large` 413 |
| Scene ops in one import | 1,000 (one scene batch) | `too_large` 413 (reason `patch_too_large`) |
| Preview lifetime | 15 minutes | `preview_stale` 409 (`preview_expired`) |
| Source applications | `Revit*`, `Rhino*` | `unsupported_source_application` 422 |
| Duplicate `applicationId` in one version | none allowed | `duplicate_source_id` 422 |

## Flow

1. **Selection.** `{ host, projectId, modelId, versionId, originOffset }`. The three ids must be Speckle's 10-hex ids. `latest`, an empty id or a malformed id gives `version_not_selected` (400) before any read.
2. **Checks, in order, before any Speckle call:**
   1. The connector is enabled and has a client (`connector_disabled` 503).
   2. The caller owns the project.
   3. The connection is a read-only Speckle import scoped to that project or scene.
   4. The connection is not revoked or expired.

   Ownership and scope failures (checks 2 and 3) are `not_owner` (404). A revoked or expired connection (check 4) is `connection_revoked` (401). After these, the host must be on the owner-approved list (`host_not_allowed` 503); the list is empty in this build.
3. **Read.** The client makes two calls, both by exact id:
   - `getVersion` (GraphQL `project.model.version`);
   - `getObjectClosure` (REST `/objects/:projectId/:objectId`).

   There is no list, search or "latest" call. A version that belongs to another project or model is `version_mismatch` (`source_unavailable` 502). A client failure is `source_unavailable`.
4. **Preview.** This is a connect/v1 `ImportPreview`: units, origin offset, sorted source ids, and added/changed/removed/unchanged counts. The diff is keyed by source id, so the same inputs always give the same ops. The plan is kept server side, and the ops are trial-applied with the scene's own `applyOps` and `validateScene`. **Nothing is written.**
5. **Apply or decline.**
   - **Decline:** writes nothing and leaves no receipt.
   - **Accept:** the preview's owner can take it once. It is refused if:
     - the scene revision moved (`preview_stale` with `currentRevision`);
     - the preview expired;
     - it is used for another scene, user or connection (`not_owner`);
     - the connection was revoked.

     Changed and removed objects are unlocked, removed and re-added locked. The version record is the last op. The batch goes through the scene's normal write path (`writeScene` → SceneGraph `/ops`), which checks `baseRevision` again. Losing that race is recorded as `preview_stale`.
6. **Re-import of the held version:** `alreadyApplied: true`, no ops, an `unchanged` receipt and no new revision.
7. **Receipts:** each exchange past validation is a connect/v1 `ExchangeReceipt` (`applied`, `unchanged` or `refused`). The directory's last exchange is the contract's `lastSuccessfulExchange` over them.

Size refusals use the contract's `too_large` (413), which #236 added to `connect-contract.ts`; their local reason (`too_large` or `patch_too_large`) and the limit hit stay in `detail`. They are recorded as refused receipts.

The remaining refusals have no fitting v1 code: `duplicate_source_id`, `unsupported_source_application`, `scene_violation`, `connector_disabled` and `host_not_allowed`. They carry `error: null` and leave no receipt; they are validation failures, not exchanges. `unsupported_format` (415) is not reused, because it describes an outbound format the receiver asked for. A shared-contract proposal for optional codes went to S01, who owns the contract; nothing here changes `connect-contract.ts`.

## Interrupted and replayed applies

The apply batch's last op writes the version record, with its `exchangeId`, in the same scene commit as the objects. The scene therefore says which exchange applied a version, even when the receipt log does not:

| Case | Behaviour (`worker/test/speckle-durability.test.ts`) |
| --- | --- |
| The same batch is posted twice | SceneGraph refuses the second with 409 (`baseRevision` moved). Nothing applies twice. |
| The write committed but its answer was lost; the retry gets 409 | The seam re-reads the scene, finds its own `exchangeId`, and records `applied` with the committed revision, not `preview_stale`. |
| The apply stopped after the scene commit, before the receipt | Replaying the preview is refused (a preview is taken once). The next import of that version is `unchanged`, writes nothing, and restores the missing `applied` receipt from the scene's record. |

## Fixture `speckle-two-versions-synthetic`

- **Model:** a Revit-shaped model in `mm` at the synthetic host `speckle.example.test`. Its source origin is placed **12 m east (+x) and 3 m toward the audience (+z)** of the scene origin.
- **Version 1 (`1111aaaa01`):**
  - south wall, 8 × 0.2 × 4 m;
  - north wall, 8 × 0.2 × 4 m;
  - column C1, 0.4 × 0.4 × 4 m, with its mesh in metres;
  - one element with no host id (skipped);
  - one Brep-only element (skipped).
- **Version 2 (`2222bbbb02`):**
  - the north wall moved 1 m north;
  - C1 removed;
  - C2 added;
  - the south wall is byte-identical.
- **Expected:**
  - v1 into an empty scene gives 3 added;
  - v1 again gives `alreadyApplied` with 3 unchanged;
  - v2 after v1 gives 1 added, 1 changed, 1 removed and 1 unchanged.

  Positions are listed in `expected`.

## Owner gates for real acceptance (exact list)

The acceptance item "Not marked passed without a real Speckle project" stands. A real run needs:

1. **One authorised model version:** the server host (for example `app.speckle.systems`), the project id, the model id and the **version id**. Ideally it is small and public, comes from Revit or Rhino, and has known units and a deliberate origin offset. Also needed: the expected placement offset, and a few measured dimensions to compare against.
2. **Network:** approval to allow that host in the environment.
3. **Access, if the model is not public:** a read-only Speckle token, added through the environment's credential form, never in chat.
4. **Integration decisions.** `worker/test/speckle-durability.test.ts` shows where main's boundary ends, using the existing fixture and the real write path (`writeScene` → SceneGraph `/ops` → D1):
   - **On main,** SceneGraph refuses an imported object: `400 Unknown kind or invalid kind params`. Nothing is stored.
   - **With the kind registered** in the same runtime, the fixture survives preview, apply, the D1 `scenes.graph` row, reopen through the API, a second version and a re-import. Source ids, scene ids, revision, locks, the user's own object and dimensions all match hand-computed values.

   **Registration** is the smallest decision: call `registerSpeckleScene()` (from `shared/speckle-mapping.ts`) where the Worker and the client load `shared/scene`. It adds the `source-element` kind and the `connect-speckle` setting, and nothing else.
   - **Effect:** scenes can hold imported, locked venue elements. MCP and the HTTP ops route could then also add `source-element` objects with arbitrary params, because the kind is not reserved to the importer. Reserving it would be a further small check in SceneGraph's commit.
   - **It must not follow the connector flag.** The test shows that if the kind is unregistered after a scene holds imported objects, the scene stays readable but **every edit to it is refused**, the user's own objects included. Rolling back by disabling the flag must leave the registration in place.

   **Storage** of previews (15 minutes, server side) and receipts needs a decision on where they live: a migration, or KV for previews. Losing a receipt is recoverable (see above), but a lost preview means previewing again.
When these exist, the remaining work is:
- the production `SpeckleReadClient`;
- the stores behind `ExchangeDeps`;
- one route pair, preview and apply, calling `startPreview` and `finishPreview`;
- switching the catalogue entry to available behind the connector flag.

Rollback stays as the issue states: disable the flag. The registration stays (see the Integration decisions above).
