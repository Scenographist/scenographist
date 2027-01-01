# Remote MCP server (#21)

Steps for testing with a real Claude or ChatGPT account are in
[connector-runs.md](connector-runs.md). None of those runs has been done.

## First task: transport and authorisation per target client

Primary-source recheck on **2026-12-08** replaces the original knowledge-only
notes. This is a later audit, not evidence that the original pre-merge research
requirement was completed on time. No receiving application was connected here.

| Target | Documented role / transport | Authorization / protocol evidence | Scenographist consequence |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/mcp) | Remote HTTP server entries; explicit `--transport http` | Explicit `--header "Authorization: Bearer …"` example. Page does not pin the client's negotiated protocol revision | Compatible configuration shape for our stateless authenticated JSON POST endpoint; actual CLI-version interoperability still requires a receiving-client test |
| [Community MCP for Blender](https://github.com/ahujasid/mcp-for-blender) (formerly blender-mcp) | Local MCP server process plus socket-based Blender add-on | Client launches `uvx mcp-for-blender`; this is not documented as a Blender remote-server consumer | An agent may configure both servers; automatic scene transfer requires a separate adapter. No direct add-on compatibility or remote bearer support is inferred |
| [Unreal MCP, current 5.9 documentation](https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-mcp-in-unreal-editor) | Experimental local HTTP **server** embedded in the editor, default loopback port 8000 | Generated agent configs point to the local server. The page does not establish inbound consumption of a remote Scenographist server or its authorization | Configure the agent separately; an Unreal server and our server do not synchronize each other. This current documentation does not retrospectively certify 5.8 |
| [Unity official MCP guide](https://unity.com/blog/unity-ai-mcp-how-to-get-started) | Editor MCP **server**, agent invokes local relay with `--mcp` | Unity approves the agent's pending connection; guide does not specify a remote-consumer bearer scheme or protocol revision | Keep relay/agent configuration separate from our remote endpoint. Installed Unity, account entitlement and adapter synchronization require their own checks |

The implemented server revisions are `2025-11-25`, `2025-06-18` and
`2025-03-26`; these are server negotiation results, not claims about every client's runtime. The
[2025 transport specification](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
allows JSON POST responses and a 405 response where no server-initiated GET
stream is offered. A stateless Hono route under `/api/` serves this profile.
This transport profile is separate from the implemented delegated OAuth
profile below. Latest-transport conformance and native receiving-application
integration remain unverified (see the boundary below).

Conclusion used for this implementation:

- **Transport**: Streamable HTTP, protocol revision `2025-11-25` (older
  `2025-06-18` and `2025-03-26` accepted in `initialize`). One endpoint, `POST /api/mcp`,
  answering every request with `application/json` (no SSE stream, no
  `Mcp-Session-Id`). This is stateless and fits a Hono route under `/api/`,
  inside `run_worker_first`; no extra Durable Object class or `[[migrations]]`
  tag is needed. `GET /api/mcp` returns 405 (no server-initiated stream).
- **Authorisation**: a static bearer token (`Authorization: Bearer <token>`),
  created in the app. Clients that accept custom headers (Claude Code) can be configured. A separately implemented script or bridge
  must be verified before claiming it works inside Blender / Unreal / Unity.
  OAuth-only clients use the implemented delegated profile below, including
  discovery, consent, token and revocation routes already in `run_worker_first`.
  A recorded Claude Code model session or a claude.ai receiving-client run
  is still required before claiming those receiving-client workflows verified.
- In-tool add-ons that reach this server
  are not built here. The UI never infers that anything is installed.

## Endpoint

`POST /api/mcp` — JSON-RPC 2.0. Methods: `initialize`, `notifications/initialized`
(202, no body), `ping`, `tools/list`, `tools/call`. Batches are not accepted
(removed in 2025-06-18).

An explicit `MCP-Protocol-Version` HTTP header must name `2025-11-25`,
`2025-06-18` or `2025-03-26`. A request with an `Origin` header from another
site gets HTTP 403 (#1284). Unsupported, empty or combined values return HTTP400 before RPC
dispatch, including on GET/DELETE. Authentication and rate limits run first.
Headerless legacy clients remain accepted, following the stateless fallback in
the [advertised transport specification](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#protocol-version-header).
The initialize body's version negotiation remains separate: a newer client
without an unsupported HTTP header receives the supported server revision and
can decide whether to proceed. This guard adds no 2026/OAuth conformance claim.

### Tools

`tools/list` is built from the #11 registry in `shared/scene-tools.ts`: `move`,
`resize`, `rotate`, `set_material` (with optional `partId`), `add`,
`place_equipment` (see [equipment](equipment.md)), `remove`
and `regenerate`. The old names `set material` and `place equipment` are still accepted in `tools/call`,
in `submit_ops` and in stored proposals, but are not listed: some assistants
refuse a tool name with a space. The scene operation is still `set material`. Each tool's `inputSchema` is that tool's `jsonSchema` with one
property added, `sceneId` (required); `worker/test/mcp.test.ts` checks the
names and schemas are equal. The MCP tools beside them:

- Read: `list_scenes`, `get_scene` (same JSON as `GET /api/scenes/:id`,
  positions and sizes in metres, status, `provenance` and `revision`),
  `get_object`, `changes_since` (the batches in the scene log after a revision,
  the same as `GET /api/scenes/:id/ops?since=`). Without `since`, it starts at
  the revision this token last read. `list_scenes` adds `pushedRevision` to a
  scene whose owner has pushed changes this token has not read.
- `return_changes` `{ sceneId, document }`: hands back edits to a published take
  as `scenographist.external-return/1` (`docs/external-return.md`). It never
  changes the scene; see Live link exchange below.
- `report_changes` `{ sceneId, revision, application, version, result }`: what
  the application did with a revision this token has read (`applied`, `partly`
  or `failed`). Both need a write token.
- `submit_ops` `{ sceneId, baseRevision, calls: [{ tool, input }] }`: several
  registry calls as one batch. When an object a call targets changed in the log
  since `baseRevision` (the log's object filter), nothing is applied, the
  result is a conflict naming the objects and the Live link tab lists it.
  The conflict's `details` carry `baseRevision` and `currentRevision` (#142),
  and the message names the current revision; re-read with `changes_since`
  from `baseRevision` or `get_scene`, then resubmit. A `baseRevision` ahead of
  the scene is refused the same way.
  A refusal is not an exchange: it records the conflict but leaves the link's
  last exchange time and revision where the last read or applied write left
  them, so the Connect directory's "last exchange" stays the last successful one (#141).
- `apply_proposal` `{ proposalId, rows? }`: the second step of a paid call.
- Around the scene (#1287, `worker/services/mcp/workspaceTools.ts`):

  | Tool | Permission | Runs |
  | --- | --- | --- |
  | `list_projects` | `scenes:read` | `listProjects`, as the projects page |
  | `create_project` | `projects:write` | `createProject`, as `POST /api/projects` |
  | `create_scene` | `projects:write` | `createSceneWithTake`, as `POST /api/projects/:id/scenes` |
  | `list_takes` | `scenes:read` | `listTakes`, without the author |
  | `plan_export` | `export` | `planExport`, writes nothing |
  | `create_export` | `export` | `createExport`, returns the package id at once |
  | `get_export` | `export` | `packageView`, plus a download link when finished |
  | `get_job` | `scenes:read` | `getJob`, without the prompt or file addresses |
  | `list_publications` | `export` | `listPublications` (#1127) |
  | `get_publication` | `export` | `requirePublication`, plus a download link |
  | `acknowledge_publication` | `export` | `acknowledgePublication`; see [take-publication.md](take-publication.md#connector-tools-1127) |

  `create_export` spends the same request budget (`RL_GENERATION`) and obeys
  the same open-package bound as the Export button. An optional `requestId`
  makes a repeat return the first package; it belongs to that connection only.
  A connection limited to a project cannot start projects and starts scenes in
  its own project only; one limited to a scene can do neither.

  Plan rules for connectors (#1277) are not decided. `assertPlanAllowsTool` in
  `worker/services/mcp/planGate.ts` is the one place to add them; it allows
  everything today. Checks the app's services make already apply.

**Download links.** `GET /api/package-downloads/:token` (`HEAD` too) gives one package or one publication as a ZIP. The signed token names the package, the account and the
connection that asked, and lasts ten minutes. Each use checks again that the
connection is live, still has `export`, still reaches the scene, and that the
scene is not deleted. Every refusal is the same 404. The link is a credential
while it lasts: anyone who has it can download that one package.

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

Every tool has a title, the hints `readOnlyHint`, `destructiveHint`,
`idempotentHint` and `openWorldHint`, and an output schema
(`worker/services/mcp/tools.ts`, #1284). `destructiveHint` is true for every
tool that replaces or removes something, even though the app can undo it.
Hints are advice to the assistant; the server checks permission itself. The
output schema covers the refusal shape `{ error, details }` as well, because
the official client library checks results that have `isError` set too. A
missing or wrong value in a call is a tool error with `status: 400`, so the
assistant can read it and correct itself.

### Paid calls (regenerate, generate_object) and who confirms them

A call list containing `regenerate` is two-step. The first call plans and
prices it with the #9 price table (`candidatePrice` in `services/dress.ts`), stores
an `mcp_proposals` row and returns `{ applied: false, proposalId, cost: {
credits }, rows }`. The scene does not change and no job starts.

Who may make the second step (decided here):

- A token created with **Allow spending** (`allowSpending: true`, off by
  default) calls `apply_proposal` and the named rows apply at once.
- Any other token cannot. `apply_proposal` returns a 403 tool error with
  `approval: "pending"`; the signed-in user sees the proposal in the Live link
  tokens panel and approves (`POST /api/live-links/proposals/:id/approve`,
  optional `{ rows, prices }`) or rejects it. Afterwards `apply_proposal` reports
  `status: "applied"` or a 409 for a rejected proposal.

A sign-in connection can never make the second step (#1288): `tokenMaySpend`
refuses it even if its row says it may spend.

`generate_object` (#1288, permission `generate`) proposes a grey shape and one
generated model for it. It is one call, not part of `submit_ops`, and the
command rail is never offered it. Approving it writes one `add` through the
revision guard and starts one job through `newCandidate`. If that job cannot
start, the shape is taken out again and the proposal waits. When nobody can say
whether it started, the shape stays and nothing is offered again.

`generate_scene` (`generate`) and `render_still` (`render`) are listed but
always refuse with `status: 503, reason: "price_missing"`: `pricing.ts` has no
row for either. A test fails when a row is added, so the tool is wired then.

The job reserves its credits when it is created, and the balance and the plan are
checked before the shape is added, as for every other job. Still missing:

- No moderation runs on the prompt (#1256).

Either way the apply goes through `applyCommand` with source `mcp`, so the job
starts through the #9 jobs service (`newCandidate`), and it counts once towards
the limit for generation requests. The credits charged are the ones the proposal
showed: when the price or provider changed, nothing starts. The app then shows
the new price for a new approval, and a token makes the call again for a new
proposal.

A proposal applies once (409 after), also when it is approved several times at
once. It waits again only when it was refused before anything started. When a
part started, `notStarted` names the other paid rows with the reason, and those
wait as a new proposal (`restProposalId`) that needs an approval of its own;
`null` means it could not be saved. A row that may have started after all is
named, and not offered again. Asking again gives the same account. An object
whose earlier result is unknown blocks the whole proposal before anything starts.

A pending proposal expires after 7 days (`PROPOSAL_DAYS`), or when the token
that made it is revoked (#1094). It is then refused with 409 and the reason, by
the app and by `apply_proposal`. Expiry is worked out when the row is read, and
again in the statement that claims it, so no scheduled job is needed. The
stored status stays `pending`. An expired one is listed with its
`expiredReason` until it is 14 days old or dismissed with `/reject`.

The scene's open Studio is told of each new, applied or rejected proposal with
`{type: "proposal"}` and shows the list. `/api/dashboard/needs-you` counts those
that can still be approved in `proposals`.

When `since` is older than the capped log (100 entries / 1 MB), `changes_since`
returns `{ resync: true }`: re-read the scene with `get_scene`.

## Tokens

Session-cookie routes only (a bearer token cannot mint another token):

- `POST /api/tokens` `{ label, clientKind: claude|chatgpt|unreal|blender|unity|godot|other, sceneId?, projectId?, access?: read|write, scopes?, allowSpending?, expiresInDays? }`
  returns the token once; only its SHA-256 is stored. New tokens expire after 30 days by default, or after a specified whole number of days from 1 to 30. Existing indefinite tokens remain valid until revoked.
- Scope (#142, migration `0017_api_token_scopes.sql`):
  - `access: "read"` can call only the tools that need `scenes:read`;
    `tools/list` offers only what the token may call, and any other tool is a
    403 tool error. A read token cannot have `allowSpending`.
  - `access: "write"` is the default, so tokens created before the migration
    keep exactly what they had.
    - `scopes` (#1287, migration `0112_connector_scopes.sql`) adds
    `projects:write` and `export`, and (#1288) `generate` and `render`, listed
    in `shared/connector-scopes.ts`.
    None is given unless asked for, and tokens made before have none.
    `projects:write` and `generate` need `access: "write"`. A tool called without its
    permission is a 403 tool error whose `details.permission` names it.
  - `projectId` limits the token to that project's scenes (404 elsewhere,
    like another user's scene); `sceneId` still limits it to one scene, and
    must belong to `projectId` when both are given.
  - The grant is read from the token row on each request, so a changed grant
    applies on the next call. Scene tool results omit private storage paths. Connectors do not receive file-read permission through scene access.
  - The Live link panel in Settings offers Access (Read and edit / Read only)
    and Scenes (All my scenes / one project).
- `GET /api/tokens` lists tokens (no secret).
- `DELETE /api/tokens/:id` revokes.
- `GET /api/live-links/proposals?sceneId=` lists pending and recently expired proposals;
  `POST /api/live-links/proposals/:id/approve` and `/reject` decide them.

A bearer token is accepted on `/api/mcp` only; sent anywhere else it gets 401.

## Delegated OAuth (#142, migration `0019_mcp_oauth.sql`)

Clients that cannot take a pasted header (claude.ai connectors, Claude Code's
`/mcp` sign-in) follow the
[2026-07-28 authorization profile](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
The supported flow is the minimum the profile requires:

- **Discovery.** An unauthenticated call to `/api/mcp` gets 401 with
  `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/api/mcp", scope="scenes:read"`
  (with `error="invalid_token"` when a token was sent). Protected resource
  metadata (RFC 9728) is served at that path and at the root well-known path;
  authorization server metadata (RFC 8414) at
  `/.well-known/oauth-authorization-server`. The Worker is both the resource and
  the authorization server; the issuer and resource use `PUBLIC_ORIGIN` when
  it is an https origin, otherwise the request origin. `wrangler.toml` runs the
  Worker first for these paths.
- **Clients.** Client ID Metadata Documents: the `client_id` is an https URL
  with a path; its document is fetched (5 s, no redirects, 16 KB) and must
  name the same `client_id`, list the redirect URI and be a public client.
  Dynamic Client Registration (`POST /api/oauth/register`, deprecated in the
  profile) is accepted for older clients, public clients only. Redirect URIs
  are https or loopback http; loopback matches on any port.
- **Authorization code + PKCE S256 only.** `GET /api/oauth/authorize` needs
  `resource` equal to `<origin>/api/mcp` (RFC 8707), a 43-character S256
  challenge and a known scope. An untrusted client or redirect gets an error
  page and is never redirected to; other errors return to the client with
  `iss` (RFC 9207). A signed-out user signs in and comes back through
  `/api/oauth/resume` (a cookie holding only the query, redirected only to the
  authorize path). The consent page names the client and the redirect host,
  and lets the user pick All my projects or one project, and narrow
  write to read. The form post must come from the app's own origin.
- **Scopes.** `scenes:read` maps to a read grant (the read tools);
  `scenes:write` to a write grant. An OAuth read token calling an editing tool
  gets HTTP 403 with `error="insufficient_scope", scope="scenes:read scenes:write"`.
  Unknown tool names and malformed RPC calls receive protocol errors without a
  scope challenge. Authenticated notifications have no response body or scope challenge.
  `offline_access` is ignored. `projects:write`, `export`, `generate` and `render`
  (#1287, #1288) are the only others; the consent page shows a box for each one asked for, and the
  grant holds those left ticked. A refresh can drop a permission, never add
  one. Nothing maps to admin or account routes.
- **Tokens.** `POST /api/oauth/token` (`authorization_code`, `refresh_token`).
  The access token (`sgo_…`) lives one hour, the refresh token (`sgr_…`) 30
  days and rotates on every use. A grant is one `api_tokens` row (label = the
  client's name, `client_kind` other, `allow_spending` 0, `expires_at`, client
  and resource) whose hash is replaced on refresh, so the previous access
  token stops working. Bearer checking, project/scene scope, Connect listing,
  `DELETE /api/tokens/:id` and the rule that a bearer token works on
  `/api/mcp` only are therefore the same code as for app tokens. OAuth grants
  never allow spending, so paid tools stay proposals.
- **Lifecycle.** A replayed authorization code revokes the grant it produced;
  a reused refresh token revokes its grant; `POST /api/oauth/revoke`
  (RFC 7009) and revoking in Connect end both tokens at once; an expired or
  wrong-resource token is a 401 `invalid_token`.
- **Audit.** `oauth_audit` keeps event (`authorize`, `token`, `refresh`,
  `revoke`, `access`), outcome (`granted`/`refused`), a reason code, and the
  user, client and grant ids. A write-scope refusal records `insufficient_scope`
  without tool arguments. The audit never stores a token, code, verifier or state.

`worker/test/mcp-oauth.test.ts` covers this with synthetic users and a stubbed
client metadata document.

## Link state

`GET /api/live-links?sceneId=` (session cookie) returns one row per live
connection that can reach the scene (#1283), app token or sign-in, newest first
and at most 50. No connection means no row, except one whose access `ended` while
the owner still has its returned changes to answer. Each has its `id`, `kind`, `label`,
`signIn` and `state`: `waiting` (no recent scene read), `connected` (seen
within 5 minutes at the current revision) or `out of sync` (behind the
revision, with a conflict, or with returned changes waiting). The UI says Waiting for scene read, Scene read
recently and Needs synchronization. A row describes what the connection last
read. It does not prove that an application imported the scene.

`kind` is claude, chatgpt, unreal, blender, unity, godot or other. A person
picks it for a token. For a sign-in it comes from the web address the code is
sent to (`applicationForRedirect`), never from the name the client gives. The
addresses for Claude and ChatGPT are not yet confirmed by a real sign-in; if
one is wrong the row reads Other MCP client, and nothing else changes. The
database keeps the newer kinds in `api_tokens.application`, because the check
on `client_kind` allows four values.

`pendingOut` = revisions in the scene's log that the tool has not read (`resync`
when the log no longer reaches back that far); `pendingIn` = returned changes
waiting for the owner.

### Live link exchange (#1126)

Session cookie only; `:id` is a connection of the account. Neither push nor pull changes the scene.

| Route | What it does |
| --- | --- |
| `POST /api/live-links/:id/push` `{ sceneId }` | Marks the unread changes as offered. Nothing is sent to the tool: it collects them with `changes_since`. 409 when this connection has not read the scene or its access ended |
| `POST /api/live-links/:id/pull` `{ sceneId }` | The oldest 10 changes this connection returned, each value compared as Sent, Current and Returned (#561) |
| `POST /api/live-links/changes/:id/accept` `{ revision, returnDigest, changes: [{ id, field }] }` | Writes the chosen values as one edit, at the revision they were compared with. This finishes the return; values left out are not kept |
| `POST /api/live-links/changes/:id/reject` | Keeps the scene as it is |

- **Repeats.** The same change sent again is the same row, whatever was decided.
  An accept whose answer was lost is recognised from the scene's log.
- **Stale.** A scene that moved on since the comparison gives 409 with
  `currentRevision`. A value changed on both sides cannot be accepted.
- **Deletion.** Leaving an object out changes nothing. An explicit deletion is
  shown and held; the owner deletes the object in Studio.
- **Limits.** 20 waiting changes per scene and tool; 512 KB each.
- **Conflicts.** A refused `submit_ops` keeps the scene's value and the tool's
  value for the owner. The tool's answer names only the objects.
- **Receiver record.** One per token and scene: what was pushed, whether it was
  read, and what the tool reported. A report is the tool's own word.

An object whose ID the tool lost cannot be matched here. Use Review a return in
Takes for that. No add-on for Blender, Unreal Engine or Unity exists, and which
one comes first is the owner's decision. `worker/test/live-exchange.test.ts`
plays the tool itself, so it shows nothing about a real application.

## Rate limiting

`RL_MCP` (120 requests / 60 s per user) applies to `/api/mcp`, which is exempt
from `RL_DEFAULT`; exhausting it does not affect the browser session's budget.

## Current specification boundary (updated 2026-12-26)

The transport negotiates 2025-11-25, 2025-06-18 and 2025-03-26. Authorization
follows the 2026-07-28 profile as described above, alongside the app tokens for
clients that send a set header. No installed Blender, Unreal, Unity, claude.ai
or ChatGPT connection is claimed from an HTTP fixture test.

`tests/e2e/mcp-client-conformance.spec.ts` runs the official client library
(`@modelcontextprotocol/sdk`, pinned in `package.json`, used by tests only)
against the local Worker in CI: initialise at 2025-11-25, list, one read, one
free edit and one refusal.

### 2026-07-28 transport: not served

The published revision was read on 2026-12-26 from the specification's own
repository (its schema, changelog, transport and tools pages). It says:

- There is no `initialize` handshake and no session. Each request names its
  revision and client capabilities in `_meta`, and `server/discover` must be
  answered.
- `Mcp-Method` and, for calls that name something, `Mcp-Name` headers are
  required and must agree with the body.
- Results carry `resultType`; list results carry `ttlMs` and `cacheScope`.
- `ping` and the GET stream are gone. An unknown method is HTTP 404.
- An unsupported revision is HTTP 400 with JSON-RPC code -32022, and a header
  that does not match the body is -32020.

What this server does with it: a request that names 2026-07-28 gets HTTP 400
with code -32600, and nothing runs. The Claude Code record below shows one
client version falling back to `initialize` after that answer.

Not verified:

- That any client works with this server at 2026-07-28. None can: it is not served.
- That other clients fall back when they get this answer.
- Whether Claude or ChatGPT asks for 2026-07-28 today. The client library
  pinned here asks for 2025-11-25 at most, so it cannot test the newer revision.

## Claude Code client check (#142, local, 2026-12-09)

A real Claude Code client, version 2.1.340, was pointed at a disposable local
Worker (`wrangler dev --local`, main `dcd087e` plus the #142 revision change)
with a synthetic account, one synthetic scene and a scene-scoped token:
`claude mcp add --transport http … --header "Authorization: Bearer …"`, then
`claude mcp get`. That command performs the connection handshake without a
model call. A logging relay in front of the Worker recorded the exchange
(`docs/evidence/mcp-claude-code-local.json`, token redacted):

| Step | Request | Answer |
| --- | --- | --- |
| 1 | `server/discover` with `MCP-Protocol-Version: 2026-07-28` | 400, JSON-RPC -32600 "Unsupported MCP protocol version" |
| 2 | `initialize`, `protocolVersion: 2025-11-25`, no version header | 200, server negotiates `2025-06-18` |
| 3 | `notifications/initialized` | 202 |
| 4 | `GET` (server stream) | 405 |
| 5 | `tools/list` | 200 |
| 6 | Token revoked in the app, then `claude mcp get` again | `server/discover` and `initialize` both 401, client reports "Failed to connect" |

So the client falls back from its 2026-07-28 discovery probe to the
implemented revision, and revocation takes effect on the next call.

Not shown here, and still required by #142's first acceptance item: a
*recorded Claude Code session* in which the model calls `list_scenes` and
`get_scene`. That needs a signed-in Claude Code with model access, so it is
left to the owner (steps in the issue). Nothing here is evidence for
claude.ai connectors (OAuth), production, Blender, Unreal or Unity.

OAuth discovery, same client, same day (branch `s01/142-oauth`): with no
header configured (`claude mcp add --transport http scn http://127.0.0.1:8799/api/mcp`,
isolated config directory), `claude mcp get` sent `POST /api/mcp` (401 with the
challenge), fetched `/.well-known/oauth-protected-resource/api/mcp` and
`/.well-known/oauth-authorization-server` (both 200) and reported
"Needs authentication". Completing the browser consent and a model-driven
`list_scenes` through the OAuth grant needs an interactive, signed-in Claude
Code session (`/mcp` → Authenticate), so it is left to the owner.

## Browser evidence for activity and synchronization

`tests/e2e/mcp-links.spec.ts` uses a disposable local HTTP client, not a native
Blender/Unreal/Unity connector. It negotiates the implemented protocol, compares
scene JSON, applies a free MCP move, observes Studio's open WebSocket update,
checks the accepted revision/source, undoes through the shared command service
and observes restoration. It checks token states and screenshots at desktop,
tablet and phone widths, then revokes the token and requires both a 401 response
and a refreshed open dialog. The original test reproduced indefinitely stale
activity from the global infinite query cache; the scoped freshness/polling fix
passes. This adds no paid calls, receiving-software installation or OAuth claim.

## S08 acceptance replay (#142)

On main `b312781`, installed Claude Code **2.1.278** repeated the non-model
connection check against an authorized disposable loopback Worker/D1. Isolated
CLI configuration was removed afterwards; the synthetic grant was revoked.
The older 2.1.340 record above is preserved unchanged. The credential-free
event record is [mcp-s08-local.json](evidence/mcp-s08-local.json).

| Caller | Step | Observed |
| --- | --- | --- |
| Claude Code `mcp get` | initialize / initialized / tools list | 200 (negotiated 2025-06-18) / 202 / 200 |
| Independent HTTP fixture | `list_scenes`, `get_scene` | Only the selected project's scene; returned scene equals the app's scene JSON |
| Claude Code after app revocation | next discovery / initialize | 401 / 401 |
| Independent HTTP fixture after revocation | next `get_scene` | 401 |

The independent HTTP read is **not** a model-driven Claude Code tool call.
The recorded model session remains outstanding in #142. No model/provider
call or production endpoint was used. Client sign-in alone is not evidence
that the model consumed the scene.

`tests/e2e/mcp-oauth.spec.ts` adds actual browser consent (keyboard Allow and
selected project), discovery and authorization-code/PKCE exchange through the
local Worker. It tests read-only tool exposure/refusal, project isolation,
admin-route refusal, stale-revision refusal without mutation, an accepted free
write, access-token rotation, expiry and next-call revocation. It independently
reads disposable local D1 audit rows to check outcomes and absence of credential
values. It uses the real 10/minute auth limiter, pacing requests rather than
replacing a binding or spoofing an address. This is a synthetic OAuth client,
not Claude Code OAuth consent or a production interoperability claim.

The browser replay reproduced Chromium blocking consent's cross-origin callback
under `form-action 'self'`; HTTP-only consent tests could not catch it. Consent
now permits that single already-validated callback origin alongside `self`.
Untrusted-client/error pages remain self-only, with scripts blocked and framing
denied. The browser test follows the actual redirect; Worker tests cover both
loopback and HTTPS callback origins and an unregistered-origin refusal.
[MDN documents the browser difference for form redirects](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/form-action).

```sh
npm run check
npm run test:worker -- worker/test/mcp.test.ts worker/test/mcp-oauth.test.ts worker/test/connect-contract.test.ts --maxWorkers=2
SCENOGRAPHIST_E2E_PORT=50672 npx playwright test tests/e2e/mcp-client-conformance.spec.ts tests/e2e/mcp-oauth.spec.ts tests/e2e/mcp-links.spec.ts --max-failures=1
```
