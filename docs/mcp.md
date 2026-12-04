# Remote MCP server (#21)

## First task: transport and authorisation per target client

Recorded from knowledge as of this branch, **without network access to the
clients' documentation**. Every row is marked *to verify* and must be checked
against the client's current documentation before this server is announced.

| Client | Transport for a remote server | Protocol revision | Authorisation | Stateless `/api/` route enough? |
| --- | --- | --- | --- | --- |
| General MCP client (Claude Code `claude mcp add --transport http … --header "Authorization: Bearer …"`, Claude Desktop / claude.ai remote connectors) | Streamable HTTP, single endpoint, JSON-RPC over POST; server may answer `application/json` instead of an SSE stream | 2025-06-18 (also negotiates 2025-03-26) | Claude Code accepts static headers (bearer works). claude.ai / Desktop remote connectors expect OAuth 2.1 with dynamic client registration; a static token is **not** accepted there | Yes for Claude Code. claude.ai connectors need an OAuth server (out of scope) |
| Blender (community `blender-mcp` add-on + its MCP server) | The add-on talks to a local socket; the MCP side runs locally over stdio. Reaching a remote server goes through a client that speaks Streamable HTTP (or a stdio-to-HTTP bridge such as `mcp-remote` with `--header`) | Follows the client/bridge | Static header via the bridge | Yes, through a bridge. *To verify* |
| Unreal Engine 5.8 (experimental MCP support) | Experimental; exposes the editor as an MCP **server** for agents. Consuming a remote server from inside the editor is not documented to us | Unknown | Unknown | Unknown. *To verify*; expect changes |
| Unity MCP (open beta, May 2026) | Unity's package exposes the editor as an MCP **server**; an agent connects to it. A remote server is reached by the agent, not by Unity | Unknown | Unknown | Same as general client. *To verify* |

Conclusion used for this implementation:

- **Transport**: Streamable HTTP, protocol revision `2025-06-18` (older
  `2025-03-26` accepted in `initialize`). One endpoint, `POST /api/mcp`,
  answering every request with `application/json` (no SSE stream, no
  `Mcp-Session-Id`). This is stateless and fits a Hono route under `/api/`,
  inside `run_worker_first`; no extra Durable Object class or `[[migrations]]`
  tag is needed. `GET /api/mcp` returns 405 (no server-initiated stream).
- **Authorisation**: a static bearer token (`Authorization: Bearer <token>`),
  created in the app. Clients that accept custom headers (Claude Code, bridges
  such as `mcp-remote`, scripted clients inside Blender / Unreal / Unity) work.
  Clients that require OAuth 2.1 (claude.ai remote connectors) do **not** work
  yet; adding an OAuth authorisation server is recorded as follow-up work and
  would add routes (`/.well-known/oauth-protected-resource`, authorise, token)
  that would have to be added to `run_worker_first`.
- In-tool add-ons that reach this server (the "installed" in "not installed")
  are not built here. Until they exist, "installed" means "a token exists for
  that client kind".

## Endpoint

`POST /api/mcp` — JSON-RPC 2.0. Methods: `initialize`, `notifications/initialized`
(202, no body), `ping`, `tools/list`, `tools/call`. Batches are not accepted
(removed in 2025-06-18).

### Tools

Read: `list_scenes`, `get_scene` (same JSON as `GET /api/scenes/:id`, positions
and sizes in metres, status, `provenance` and `revision`), `get_object`,
`changes_since` (the batches in the scene log after a revision, the same as
`GET /api/scenes/:id/ops?since=`).

Write: the scene operation tools defined once in `shared/scene-tools.ts`
(`add_object`, `remove_object`, `move_object`, `resize_object`,
`rotate_object`, `rename_object`, `reparent_object`, `set_object_params`,
`set_object_status`, `set_object_role`, `set_object_material`,
`set_object_notes`, `set_object_visible`, `set_object_locked`). Each takes
`sceneId` and `baseRevision` and applies one batch through the scene's Durable
Object with source `mcp` (the label on the log entry). `submit_ops` sends
several operations against a base revision and refuses with a conflict when any
touched object changed in the log since that base; neither side's change is
applied and the conflict is stored for the Live link tab.

No tool input can set provenance; the server derives it. Every write tool
reports `cost: "free"`. Regenerate (the only paid operation) is **not offered**
until #9 adds the price table and jobs service; the two-step propose/apply flow
is documented for it but has nothing to price yet. Takes (`createTake`, #10) are
not created yet; undo is the existing scene log.

Bounds, overlap and document limits are the typed violations from
`validateScene`; they come back as a tool error result with `details`. Lock
rules arrive with #7 and will surface through the same path.

When `since` is older than the capped log (100 entries / 1 MB), `changes_since`
returns `{ resync: true }`: re-read the scene with `get_scene`.

## Tokens

Session-cookie routes only (a bearer token cannot mint another token):

- `POST /api/tokens` `{ label, clientKind: blender|unreal|unity|other, sceneId? }`
  returns the token once; only its SHA-256 is stored.
- `GET /api/tokens` lists tokens (no secret).
- `DELETE /api/tokens/:id` revokes.

A bearer token is accepted on `/api/mcp` only; sent anywhere else it gets 401.

## Link state

`GET /api/live-links?sceneId=` (session cookie) returns one row per client kind
(Blender, Unreal Engine, Unity): `not installed` (no live token),
`waiting` (token never used), `connected` (seen within 5 minutes at the
current revision), `out of sync` (behind the revision, or with a conflict).
`pendingOut` = revisions the tool has not read; `pendingIn` = changes the tool
sent that were refused as conflicts.

## Rate limiting

`RL_MCP` (120 requests / 60 s per user) applies to `/api/mcp`, which is exempt
from `RL_DEFAULT`; exhausting it does not affect the browser session's budget.
