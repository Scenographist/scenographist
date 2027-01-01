# Speckle read-only import (#143, #1124, #1125)

**Status: built, switched off, and never run against a real Speckle server.**
- The routes answer 503 `connector_disabled` unless `SPECKLE_IMPORT_ENABLED` is `on`.
- No server is approved: `SPECKLE_ALLOWED_HOSTS` is empty unless it is set.
- Connect still lists Speckle as "Not available yet". The app has no screen for adding a connection or a preview.

This document fixes how one selected Revit or Rhino model version becomes scene objects. These modules implement it:

| File | What it does |
| --- | --- |
| `shared/speckle-mapping.ts` | Pure reader and mapping: units, axis, origin offset, source ids, diff |
| `worker/services/speckle-import.ts` | Version-pinned preview and apply, through an injected read client |
| `worker/services/speckle-exchange.ts` | Connect v1 receipt and preview rules (#141, #217) |
| `worker/services/speckle-store.ts` | Connections, previews and receipts in D1 (#1124) |
| `worker/services/speckle-client.ts` | The reader that contacts a Speckle server (#1125) |
| `worker/routes/connections.ts` | The routes |

They are checked offline by the `worker/test/speckle-*.test.ts` files; the reader is checked with a stubbed `fetch` only. The test data is the authored fixture `docs/contracts/speckle-import.v1.fixture.json` (`speckle-two-versions-synthetic`): a Revit-shaped model in two versions, served by a fake client. **No Speckle account, server, token or paid call was used.**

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

   Ownership and scope failures (checks 2 and 3) are `not_owner` (404). A revoked or expired connection (check 4) is `connection_revoked` (401). After these, the host must be on the owner-approved list (`host_not_allowed` 503); the list is empty by default.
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

## Settings

| Setting | Value | When it is missing |
| --- | --- | --- |
| `SPECKLE_IMPORT_ENABLED` | exactly `on` | Every route answers 503 `connector_disabled`, except revoking |
| `SPECKLE_ALLOWED_HOSTS` | Server names, separated by commas or spaces. No address, port or `*` | No server can be contacted (`host_not_allowed` 503) |
| `CONNECTOR_TOKEN_KEY` (secret) | 32 random bytes in base64 | A connection with a token is refused, 503 `token_storage_unavailable`. A public model needs no token |

Changing `CONNECTOR_TOKEN_KEY` makes stored tokens unreadable (503 `token_unreadable`): revoke those connections and connect again. There is no re-encryption step.

## Routes (owner's session only; another account gets 404)

| Route | What it does |
| --- | --- |
| `GET /api/connections` | The caller's connections with their last import. Says whether there is a token, never the token |
| `POST /api/connections` | `{ connector: "speckle", label, host, projectId?, sceneId?, token?, expiresInDays? }` |
| `DELETE /api/connections/:id` | Revokes: forgets the token and open previews, keeps the receipts. Works while the import is off, so a token can always be taken back |
| `POST /api/connections/:id/previews` | `{ sceneId, projectId, modelId, versionId, originOffset }`. The two calls to Speckle happen here |
| `POST /api/connections/:id/previews/:previewId/decision` | `{ decision: "accept" }` or `"decline"`, once |

## What is stored (migration 0064)

- **Token:** AES-256-GCM, bound to its account and connection, so a copied row does not open elsewhere. It is read only to call the connection's own server, and never returned or logged.
- **Preview:** one open preview per connection and scene. Taking it deletes it in the same statement. An hourly sweep removes expired ones.
- **Receipts:** one row per exchange, never changed.
- **Database restore:** a restore to an earlier moment can bring back a connection revoked since. The withdrawal record (#548) does not cover these connections. Revoke it again, and revoke the token at Speckle.

## The reader

It sends two requests, a GraphQL `POST /graphql` and `GET /objects/<project>/<object>`, over https to the connection's server.

| Rule | Limit | Refusal (`source_unavailable`, 502, unless stated) |
| --- | --- | --- |
| Server on the approved list, by exact name | – | nothing is sent |
| Redirects | none followed, not even to the same server | `redirected` |
| Time | 20 s for the version, 60 s for the objects | `timeout` |
| Size | 256 KB for the version, 24 MB for the objects | `too_large` 413 |
| 401, 403 or a GraphQL access error | – | `access_refused`; the message says the token may have been revoked |

An error never repeats the server's own text. Scenographist **cannot check what a token is allowed to do**. Give it a token that can only read.

## The kind and the version record belong to the importer

`shared/registrations.ts` registers `source-element` and `connect-speckle` always, whatever the setting, because a scene with an unregistered kind refuses every edit.

SceneGraph refuses (422) any other write that adds an imported element, changes where one came from, or changes the version record. This covers the HTTP routes, MCP and commands. Unlocking, moving, resizing and deleting an imported element stay allowed. Restoring a take is the one exception, because the take was frozen from the same scene. Putting a deleted imported element back in any other way, Undo included, is refused: restore a take or import the version again.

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
4. **Settings on a preview deployment:** the three above. Generate the key with `openssl rand -base64 32` and store it with `wrangler secret put CONNECTOR_TOKEN_KEY`.

### The live run, step by step

Nobody has done this yet. Use a scene made for the test, on a preview deployment, signed in as its owner. Steps 2 to 8 are requests from the signed-in browser session.

1. In Speckle, make a token that can only read projects, on an account that sees only the chosen project. Write down the expected size and position of three elements.
2. `GET /api/connections` answers `{ "connections": [] }`. A 503 means the import is still off.
3. `POST /api/connections` with the host and, if the model is private, the token. Check that the answer has `hasToken` and no token.
4. `POST /api/connections/:id/previews` with the exact ids and origin offset. Record the units, the counts and the skipped list. Check that the scene's revision has not moved.
5. Accept it. Check the receipt, the three elements in Studio, and that the revision went up by one.
6. Preview and accept the same version again: `alreadyApplied` is true and the revision stays.
7. In the source application, move one element, delete one and add one. Send a new version. Preview it: the counts must match those edits. Accept it, and check that elements that did not change keep their scene ids.
8. Revoke the token in Speckle and preview again: 502, with the message that access may have been revoked, and an unchanged scene. Then `DELETE` the connection.
9. Read the Worker's logs for the run and check that the token is not there.
10. Record the server, the Speckle version, the source application and version, the ids, the measured differences and the date in `docs/receiving-tools.md`.

If the reader fails at step 4 with `unreadable`, the server's answer differs from what the stubbed tests assume. Keep the import off and record the difference.

Only after this run: switch the catalogue entry to `available`, which also shows the connections list in Connect, and build the screen for adding a connection.

## Rollback

Set `SPECKLE_IMPORT_ENABLED` to anything but `on`. Imported scenes stay readable and editable, because the registration stays. An older Worker without the registration refuses every edit to a scene that holds imported elements.
