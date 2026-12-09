# Connect directory (#141)

The Apps page opens with a Connect directory: every connector, grouped by
**Venue input**, **Scene automation** and **Handoff**, and each Live link token
as a connection.

## Exchange modes (the live/versioned contract)

Every connector in `client/src/components/connect/catalogue.ts` declares one:

| Mode | Label | Meaning |
| --- | --- | --- |
| `live` | Live sync | The tool and the scene stay in step while both are open. Only the MCP endpoint (#21, #142) is live today. |
| `versioned` | Versioned exchange | Explicit, numbered exchanges: Google Drive import (#146), Speckle (#143), published takes (#145). |
| `files` | Files only · not live sync | A one-off package; nothing updates afterwards (handoff packs, photo and plan uploads). |

A test asserts that no `files` connector is labelled live. A connector is
marked **Available** only when this build does it. Otherwise it reads **Not
available yet** with its issue, or, for Blender, Unreal Engine and Unity,
**Receiving application not verified**. Our MCP side is built, but no bridge
inside those applications has been verified (see `docs/mcp.md`).

## Connections

Each unrevoked token from `GET /api/tokens` is a connection showing:

- **Direction.** Two-way for a write token; out of Scenographist (read only) for a read token (#142).
- **Scope.** All my scenes, one project or one scene.
- **Last exchange.** `lastExchangeAt` is the latest `scene_links.last_seen_at` for the token, written when a tool call reaches a scene. `last_used_at` is touched by any authenticated request, including refused ones, so it isn't used here.
- **State.** Most urgent first:
  1. Revoked
  2. Expired. App tokens don't expire yet; this covers OAuth tokens once #142 adds them.
  3. Conflicting revision (`conflictScenes > 0`)
  4. Read-only connection
  5. Connected
  6. Never used
- **Revoke.** `DELETE /api/tokens/:id`. The token's next MCP request gets 401. `worker/test/mcp.test.ts` covers this, and a real Claude Code client was checked against a local Worker (`docs/mcp.md`).

Artboards from #149 haven't landed. The layout uses the existing shell and
tokens and should be reconciled with them when they do.
