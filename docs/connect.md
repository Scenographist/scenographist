# Connect directory (#141)

The Apps page opens with a Connect directory: every connector, grouped by
**Venue input**, **Scene automation** and **Handoff**, and each Live link token
as a connection.

From a project, choose **Open conversations**, then **Add attachment**, then
**Connectors**. The sheet shows the project's name and grants scoped to the
project or one of its scenes. The full list, including grants that cover all
scenes, is available in Apps. If the scene list fails to load, project grants stay visible while scene-only
grants wait for a successful retry. Closing the sheet returns focus to the
attachment button and preserves the draft in the composer.

## Exchange modes (the live/versioned contract)

Every connector in `client/src/components/connect/catalogue.ts` declares one:

| Mode | Label | Meaning |
| --- | --- | --- |
| `live` | Live sync | The tool and the scene stay in step while both are open. Only the MCP endpoint (#21, #142) is live today. |
| `versioned` | Versioned exchange | Explicit, numbered exchanges: Google Drive import (#146), Speckle (#143), published takes (#145). |
| `files` | Files only · not live sync | A one-off package; nothing updates afterwards (handoff packs, photo and plan uploads). |

A test asserts that no `files` connector is labelled live. A connector is
marked **Available** only when this build does it. Otherwise it reads **Not
available yet** with its issue.

## One card per application (#1283)

Claude, ChatGPT, Godot, Blender, Unreal Engine and Unity each have a card. The
card's state is never typed into the catalogue. `applicationStatus` in
`shared/connector-applications.ts` reads it from `APPLICATION_RECORDS`, where
each line names a dated file in `docs/receiving` or `docs/evidence`:

| State | When |
| --- | --- |
| Available | The newest record passed and covers the whole run |
| Partly tested | The newest record passed, but some steps were not done |
| Last test failed | The newest record failed |
| Last test is out of date | A weekly check failed, or no pass was recorded for nine days |
| Not yet opened in … | A 3D application with no record (Unreal Engine and Unity, until #562) |
| Not tested yet | An assistant with no record |

The weekly Godot job cannot write to the repository, and the app does not ask
GitHub. Someone must add each pass to `SCHEDULED_CHECKS`; if nobody does, or the
job fails, the card goes out of date by itself. To say so at once, record the
failure there.

The assistant cards show the address with a copy button, how to sign in or use
a token, the permissions, and that a sign-in cannot spend. To test one for
real, follow [connector-runs.md](connector-runs.md). The order of the cards is
an owner decision (#1311); today they follow the groups on the page.

## Connections

Each unrevoked token from `GET /api/tokens` is a connection showing:

- **Direction.** Two-way for a write token; out of Scenographist (read only) for a read token (#142).
- **Scope.** All my scenes, one project or one scene.
- **Last exchange.** `lastExchangeAt` is the latest `scene_links.last_seen_at` for the token, written when a tool call reaches a scene. `last_used_at` is touched by any authenticated request, including refused ones, so it isn't used here.
- **State.** Most urgent first:
  1. Revoked
  2. Expired. App tokens don't expire. For an OAuth grant (#142) this is when the grant ends (its refresh token), not the hour-long access token.
  3. Conflicting revision (`conflictScenes > 0`)
  4. Read-only connection
  5. Connected
  6. Never used
- **Revoke.** `DELETE /api/tokens/:id`. The token's next MCP request gets 401. `worker/test/mcp.test.ts` covers this, and a real Claude Code client was checked against a local Worker (`docs/mcp.md`).

Artboards from #149 haven't landed. The layout uses the existing shell and
tokens and should be reconciled with them when they do.

## Exchange contract for versioned connectors (`scenographist.connect/v1`)

`shared/connect-contract.ts` is the boundary that Speckle import (#143), published takes (#145) and Drive import (#146) build on. The named fixture is `docs/contracts/connect.v1.fixture.json` (`connect-v1-synthetic`, all synthetic), and `worker/test/connect-contract.test.ts` checks it.

| Concern | Contract |
| --- | --- |
| Selected version | `SourceVersion`: the source system's immutable `versionId`, with host, project and model where they apply. "Latest" is never accepted; the refusal code is `version_not_selected`. |
| Scope | `{ projectId, sceneId \| null }`. |
| Ownership | The signed-in owner of the project. Any other project or scene is a 404 `not_owner`, so ids don't leak. Receipts are listed only to their `ownerId`. |
| Import preview | `ImportPreview` is built before any write. It holds the base revision, the source units with their factor to metres, the origin offset (kept, never zeroed), counts of added/changed/removed/unchanged, source ids, `alreadyApplied` and an expiry. Applying it after the scene has moved gives `preview_stale`. |
| Receipt | One `ExchangeReceipt` per exchange: `applied`, `unchanged` (the same version re-applied, no new revision) or `refused` (with a stable `error`). For #145, `target` names the receiving application and its version. |
| Revocation | `canExchange` is false once `revokedAt` or `expiresAt` has passed. The next attempt is `connection_revoked`. Past receipts and the last exchange stay visible. |
| Last successful exchange | The newest receipt that was not refused (`lastSuccessfulExchange`). For MCP tokens it is `lastExchangeAt` from `GET /api/tokens`. |

The existing MCP list and revoke behaviour is the baseline. `connectionFromToken` maps a token row onto the same `Connection` shape, and the test confirms that revoking it from the list blocks its next MCP request.

Refusal codes: `not_owner` 404, `connection_revoked` 401, `version_not_selected` 400, `unsupported_units` 422, `preview_stale` 409 (with `currentRevision`), `source_unavailable` 502, `unsupported_format` 415 (with `requestedFormat` and `acceptedFormats`), `not_selected` 404, `selection_expired` 410 and `too_large` 413 (the last three from the Drive boundary, #146: `docs/drive-import.md`).

### Compared with the #149 Connect candidate (unsigned, 9 Dec)

S03's candidate shows one row per connection: direction, data, last exchange and revoke. It also has expired, stale revision and unsupported receiver states, and a revoke confirmation saying "the next exchange fails; nothing already sent is recalled". The contract covers each of these:

| Candidate | Contract |
| --- | --- |
| Direction, Data | `Connection.direction`; the catalogue's `data` |
| Last exchange | `lastSuccessfulExchange` |
| Expired: "Reconnect" | `expiresAt` and `canExchange`. The directory label is "Expired: connect again from the tool". |
| Stale revision: "Re-sync from rev 41" | `preview_stale` with `currentRevision` |
| Unsupported receiver: "Send IFC 4 or PDF instead" | `unsupported_format` with `requestedFormat` and `acceptedFormats` |
| Revoke: next exchange fails, nothing recalled | `canExchange` is false after revocation; receipts and the last exchange stay |

The candidate's example rows (DXF survey import, IFC fabricator handoff, OSC cue sync) are illustrations. They are not connectors in this build, and the directory does not list them as available.

Versioning rules: adding an optional field stays in v1. Changing or removing a field's meaning needs `connect/v2`.

## Directory acceptance replay (#141)

`tests/e2e/connect-directory.spec.ts` exercises the real Apps directory and
local HTTP endpoint at 1440×900 and 390×844. It covers loading and empty states,
the three groups, direction/data/availability, one-project read-only scope and
its successful-read timestamp, a conflicting writer, an expired token and a
previously revoked token. File exports stay labelled **Files only · not live
sync**; the unverified receiving-application label remains explicit.

It keyboard-activates Revoke, first with a labelled synthetic 503 refusal
(the grant still works), then against the real route. The very next request
with that token must be 401, while another grant still reads the scene. The
tests use disposable local D1 for expiry and all other transitions use the
existing APIs. Default axe checks cover the directory at both widths. No
provider, model, production or paid operation is involved.

The correction to last-successful-exchange after refused writes is independently
owned by #267; this regression does not reimplement or publish that change.
Private #149 Connect frames were delivered with #215, superseding the earlier
"not landed" note above. Their links and images remain private. Current browser
reinspection could not load the saved artifact; this replay therefore does not
claim new visual sign-off. Owner design approval and physical-phone/spoken-AT
evidence remain separate from these synthetic browser checks.

```sh
npm run check
npm run test:client -- client/src/components/connect/directory.test.tsx --maxWorkers=1
SCENOGRAPHIST_E2E_PORT=50674 npx playwright test tests/e2e/connect-directory.spec.ts --max-failures=1
```

Speckle is now listed under **Venue input**, coming in, to match #143's read-only import. It was previously listed as an outbound handoff. Its offline boundary on this contract (version-pinned preview, units, axis, origin offset and source ids) is in `docs/speckle-import.md`, with its routes, stores and reader (#1124, #1125). It is switched off by default, so the connector stays not available. When its catalogue entry becomes available, the directory also lists Speckle connections with a Revoke button.
