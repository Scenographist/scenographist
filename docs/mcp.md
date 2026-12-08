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

`tools/list` is built from the #11 registry in `shared/scene-tools.ts`: `move`,
`resize`, `rotate`, `set material` (with optional `partId`), `add`, `remove`
and `regenerate`. Each tool's `inputSchema` is that tool's `jsonSchema` with one
property added, `sceneId` (required); `worker/test/mcp.test.ts` checks the
names and schemas are equal. Six MCP tools sit beside them:

- Read: `list_scenes`, `get_scene` (same JSON as `GET /api/scenes/:id`,
  positions and sizes in metres, status, `provenance` and `revision`),
  `get_object`, `changes_since` (the batches in the scene log after a revision,
  the same as `GET /api/scenes/:id/ops?since=`).
- `submit_ops` `{ sceneId, baseRevision, calls: [{ tool, input }] }`: several
  registry calls as one batch. When an object a call targets changed in the log
  since `baseRevision` (the log's object filter), nothing is applied, the
  result is a conflict naming the objects and the Live link tab lists it.
- `apply_proposal` `{ proposalId, rows? }`: the second step of a paid call.

Every call runs through `applyCommand` in `worker/services/sceneCommands.ts`
(#11) with source `mcp`: the same re-plan against the current scene and
ownership check, one batch through the scene's Durable Object (the #3 log
records source `mcp`), one take through `createTake` (#10), one
`scene_commands` row. The Console lists it and `POST /api/commands/:id/undo`
undoes it like a rail edit (the inverse batch keeps source `mcp`). Nothing here
re-implements an operation or re-checks a rule: a bounds, overlap, object-lock
or structure-lock refusal is a tool error whose message is the validator's
reason and whose `details.violations` are its typed violations. No tool input
can set provenance (the strict schemas refuse it); the server derives it.

Free calls apply in one step and report `cost: "free"` per row.

### Paid calls (regenerate) and who confirms them

A call list containing `regenerate` is two-step. The first call plans and
prices it with the #9 price table (`candidateCredits` in `pricing.ts`), stores
an `mcp_proposals` row and returns `{ applied: false, proposalId, cost: {
credits }, rows }`. The scene does not change and no job starts.

Who may make the second step (decided here):

- A token created with **Allow spending** (`allowSpending: true`, off by
  default) calls `apply_proposal` and the named rows apply at once.
- Any other token cannot. `apply_proposal` returns a 403 tool error with
  `approval: "pending"`; the signed-in user sees the proposal in the Live link
  tokens panel and approves (`POST /api/live-links/proposals/:id/approve`,
  optional `{ rows }`) or rejects it. Afterwards `apply_proposal` reports
  `status: "applied"` or a 409 for a rejected proposal.

Either way the apply goes through `applyCommand` with source `mcp`, so the job
starts through the #9 jobs service (`newCandidate`) and the credits charged
are the server's price at apply time. A proposal applies once (409 after).

When `since` is older than the capped log (100 entries / 1 MB), `changes_since`
returns `{ resync: true }`: re-read the scene with `get_scene`.

## Tokens

Session-cookie routes only (a bearer token cannot mint another token):

- `POST /api/tokens` `{ label, clientKind: blender|unreal|unity|other, sceneId?, allowSpending? }`
  returns the token once; only its SHA-256 is stored.
- `GET /api/tokens` lists tokens (no secret).
- `DELETE /api/tokens/:id` revokes.
- `GET /api/live-links/proposals?sceneId=` lists pending paid proposals;
  `POST /api/live-links/proposals/:id/approve` and `/reject` decide them.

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

## Current specification boundary (2026-12-08 audit)

The implementation explicitly negotiates 2025-06-18/2025-03-26. It is not a claim
of full [2026-07-28 transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
or [authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
conformance. The newer specification revises streaming/cancellation/session
behavior and requires OAuth protected-resource discovery when its authorization
profile is implemented. Dynamic client registration is now deprecated in favor
of client metadata documents; it is not the only current discovery option.
The current static app-token endpoint remains useful for configured-header
clients, with tests for owner isolation/revocation/cost-before-apply/conflicts.
Native remote connectors needing OAuth discovery remain an engineering follow-up
plus receiving-client verification; no installed Blender/Unreal/Unity/Claude
connection is claimed from an HTTP fixture test.
