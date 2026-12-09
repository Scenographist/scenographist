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
| Scene ops in one import | 1,000 (one scene batch) | `patch_too_large` 413 |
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

Refusals that the v1 contract has no code for (`duplicate_source_id`, `too_large`, `patch_too_large`, `scene_violation`, `unsupported_source_application`, `connector_disabled`, `host_not_allowed`) carry `error: null` and leave no receipt. They are validation failures, not exchanges. If the owner wants them listed in Connect, they need new optional codes in `connect-contract.ts`. #146 adds `too_large` on its own branch (`s01/146-drive-selection`), which is not on main yet.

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
4. **Integration decisions:**
   - **Registration:** registering the `source-element` kind and the `connect-speckle` setting in the SceneGraph Durable Object and the client. This is not done yet. Until then, scenes on main cannot hold imported objects, and MCP cannot create them.
   - **Storage:** where previews and receipts are stored (a migration).
   - **Production client:** the GraphQL and REST calls above, bounded by the limits.

When these exist, the remaining work is:
- the production `SpeckleReadClient`;
- the stores behind `ExchangeDeps`;
- one route pair, preview and apply, calling `startPreview` and `finishPreview`;
- switching the catalogue entry to available behind the connector flag.

Rollback stays as the issue states: disable the flag.
