# Scenographist

AI-powered scenography platform for set design, architecture, interior design, and film pre-visualization.

## Overview

Scenographist gives designers, scenographers, architects, and film pre-vis teams AI-powered tools to create concepts, renders, and CAD outputs.

The backend runs on Cloudflare Workers. An earlier Express/Replit implementation still exists under `server/` and is kept only as a reference during the migration; it is not the deployment target. See "Legacy Express server" at the end.

## Tech Stack

- **Frontend**: React + TypeScript + Vite, Tailwind CSS + shadcn/ui, wouter, TanStack Query
- **Backend**: Cloudflare Workers + Hono
- **Database**: Cloudflare D1 (SQLite)
- **Object storage**: Cloudflare R2 (generated renders, 3D models, uploads)
- **Inference**: Workers AI (Llama for prompt refinement, FLUX for images), optionally via AI Gateway
- **3D generation**: Meshy, run asynchronously through Cloudflare Queues and a Durable Object
- **Auth**: Server-side sessions in D1 — email/password (bcrypt), Google OAuth 2.0, X OAuth 2.0 with PKCE
- **Billing**: Stripe Checkout and Billing Portal, with subscription state driven by webhooks

## Project Structure

```
worker/
├── routes/scenes.ts       # Scene CRUD, operations, live WebSocket
├── routes/breakdown.ts    # Brief extraction, edits, confirmation
├── durable/SceneGraph.ts  # Serialised scene writes and broadcasts
├── services/scene.ts      # Validated server-only scene write path
├── services/breakdown.ts  # Workers AI JSON-mode extraction
├── index.ts              # Entry point: middleware, route mounting, queue consumer
├── env.ts                # Binding and context types
├── auth/
│   ├── session.ts        # D1-backed sessions
│   └── oauth.ts          # Shared OAuth state and PKCE helpers
├── middleware/
│   ├── auth.ts           # requireAuth (deny-by-default), requireTier
│   └── rateLimit.ts      # Cloudflare rate-limit bindings
├── routes/
│   ├── auth.ts           # Register, login, logout, Google, X
│   ├── projects.ts       # Projects, chats, versions
│   ├── messages.ts       # Chat messages and AI turns
│   ├── tasks.ts          # Tasks and sprints
│   ├── generation.ts     # Image generation, 3D jobs, iteration
│   ├── assets.ts         # R2 upload and download
│   ├── dress.ts          # Per-object generation, candidates, estimate (#9)
│   ├── takes.ts          # Take tree, restore, branch, approve, diff (#10)
│   ├── commands.ts       # Command rail: propose, apply, undo (#11)
│   ├── worlds.ts         # World layer: create, estimate, scans (#12)
│   └── billing.ts        # Stripe checkout, portal, products, webhook
├── services/
│   ├── generation.ts     # Workers AI, prompt building, R2 storage
│   ├── meshy.ts          # Text/image-to-3D provider
│   ├── tripo.ts          # Second mesh provider (gated by the register)
│   ├── adapters.ts       # Provider adapters by job kind and provider (#9)
│   ├── jobs.ts           # insertJob, retryJob, regenerateObject (#9)
│   ├── pricing.ts        # Credit unit, price table, estimate (#9)
│   ├── providers.ts      # Provider register and status check (#8)
│   ├── takes.ts          # createTake, restore, branch (#10)
│   ├── dress.ts          # One object's job: prompt, provider, candidates (#9)
│   ├── sceneCommands.ts  # Rail planner, model call, apply, undo (#11)
│   ├── worldlabs.ts      # World API client (#12)
│   ├── worldLayout.ts    # From blockout: boxes as the world layout (#12)
│   └── stripe.ts         # Stripe REST client, webhook verification
├── durable/
│   └── GenerationJob.ts  # Polls a long-running 3D job via alarms
├── queue.ts              # Queue consumer: starts provider tasks
└── test/                 # Vitest suites (workers pool)
client/src/               # React app (unchanged structure)
shared/schema.ts          # Types shared by client and worker
shared/scene.ts           # Scene schema, kind/settings registries, operations, geometry
shared/breakdown.ts       # Brief rows, source verification, deterministic layout
shared/blockout-geometry.ts # Footprint, tallest point, snapping (#7)
shared/dress.ts           # Job type, fit, dress settings (#9)
shared/takes.ts           # Take types, diffScenes, summarise (#10)
shared/scene-tools.ts     # Scene operations as typed tools (#11, #21)
shared/world.ts           # World kind params, point budgets, upload limit (#12)
migrations/               # D1 schema migrations
seeds/dev.sql             # Local development seed data
```

## Local Development

```bash
npm install
npm run db:migrate     # apply D1 migrations locally
npm run db:seed        # load dev data (dev@scenographist.test / devpassword)
npm run dev            # build the client, then run wrangler dev
npm test               # vitest against local D1/R2
npm run check          # typecheck client and worker
```

## Deployment

```bash
wrangler d1 create scenographist        # paste the id into wrangler.toml
wrangler r2 bucket create scenographist-assets
wrangler queues create scenographist-generation
wrangler queues create scenographist-generation-dlq
npm run db:migrate:remote
npm run deploy
```

Secrets are set with `wrangler secret put` and never committed:

| Secret                                      | Purpose                           |
| ------------------------------------------- | --------------------------------- |
| `SESSION_SECRET`                            | Session signing                   |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google sign-in                    |
| `X_CLIENT_ID` / `X_CLIENT_SECRET`           | X sign-in                         |
| `STRIPE_SECRET_KEY`                         | Checkout, portal, product listing |
| `STRIPE_WEBHOOK_SECRET`                     | Webhook signature verification    |
| `MESHY_API_KEY`                             | 3D generation                     |
| `TRIPO_API_KEY`                             | Second mesh provider (Tripo, #9); runs only once its register row is confirmed |
| `WORLDLABS_API_KEY`                         | World layer (World Labs, #12); runs only once its register row is confirmed |

`AI_GATEWAY_ID` is optional; setting it routes Workers AI calls through AI Gateway for caching and cost tracking.

## Authentication

Sessions are stored in D1. The cookie carries 256 bits of random data; only its SHA-256 is stored, so a database dump cannot be replayed as a cookie.

`requireAuth` is applied once across `/api/*` and is **deny-by-default** — routes must opt out through `PUBLIC_PATHS` in `worker/middleware/auth.ts`. A new endpoint is therefore protected unless someone deliberately exposes it.

Routes:

- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/logout`
- `GET /api/auth/user`
- `GET /api/auth/google` → `GET /api/auth/google/callback`
- `GET /api/auth/twitter` → `GET /api/auth/twitter/callback`

Google links an existing account by email only when Google reports the address verified. X's OAuth 2.0 user endpoint returns no email, so an X sign-in always creates its own account rather than guessing at a link.

Two path prefixes use a different authenticator, listed in `AUTHENTICATORS` in `worker/middleware/auth.ts`. Their credentials are accepted nowhere else, and the session cookie is never consulted for them:

- `/api/review/` — review-link tokens (#19). Tokens are stored as SHA-256 hashes and shown once at creation. A password-protected link is unlocked once (bcrypt) for a 12-hour HMAC grant signed with `SESSION_SECRET`. The authenticator sets a reviewer context, never a user id.
- `/api/mcp` — API bearer tokens (#21), sent as `Authorization: Bearer <token>`. Create one with `POST /api/tokens {label, clientKind, sceneId?}` (Settings › Data Controls); it is shown once and only its SHA-256 is stored. Revoke with `DELETE /api/tokens/:id`. The token routes accept the session cookie only, so a token cannot mint another token, and a bearer token gets 401 on every route outside `/api/mcp`.

## Authorization

Every user-owned table carries a `user_id` foreign key, and every query filters on it. Reading or mutating another user's record returns **404, not 403**, so endpoints cannot be used to confirm which ids exist.

## Rate Limiting

Cloudflare rate-limit bindings, keyed by user id when authenticated and by `cf-connecting-ip` otherwise:

- Auth endpoints: 10/min
- Generation endpoints: 30/min
- Everything else: 100/min
- Review links (`/api/review/*`, keyed by link id plus `cf-connecting-ip`): unlock and comment posts 10/min (`RL_REVIEW_STRICT`), reads 120/min (`RL_REVIEW`), asset reads 600/min (`RL_REVIEW_ASSETS`)
- MCP (`/api/mcp`, keyed by user): 120/min (`RL_MCP`)

`/api/review/*` and `/api/mcp` are excluded from the 100/min default, so reviewers and tool traffic never spend the web app's budget.

Note that these use **fixed** windows, not sliding ones — a burst straddling a boundary is counted against two windows.

## Limits

- Message content: 10,000 characters (enforced server-side)
- Attachments per message: 10
- Reference images per breakdown: 6, uploaded image keys owned by the caller
- Scene: 500 objects / 1,000,000 UTF-8 bytes; lengths in metres
- Upload size: 25 MB
- Splat upload (`PUT /api/worlds/scans/upload`): 100 MB, one streamed PUT with Content-Length (411 without, 413 above)
- World point budgets: Draft 500,000, Final 2,000,000, phone layout (≤ 640 px wide) 150,000; above a budget a world loads at reduced detail, below a quarter of it not at all
- Attachments must reference an uploaded R2 object; data URLs are rejected

## API

### Projects, chats, messages

- `GET|POST /api/projects`, `GET|PATCH|DELETE /api/projects/:id`
- `GET|POST /api/projects/:id/chats`, `PATCH|DELETE /api/chats/:chatId`
- `GET|POST /api/chats/:chatId/messages`
- `GET|POST /api/projects/:id/versions`

Creating a project checks the requested `chatType` against the subscription tier recorded by the Stripe webhook.

### Scenes and breakdowns

- `GET|POST /api/projects/:id/scenes` — list/create scenes; optional discipline defaults from project category
- `GET|PUT|DELETE /api/scenes/:id` — snapshot, replace objects/optional metadata with `baseRevision`, delete
- `POST /api/scenes/:id/ops` — `{baseRevision, ops}`; rejects a stale revision (409) or invalid geometry (422 with violations)
- `GET /api/scenes/:id/ops?since=N&objectId=...` — capped accepted operation history, optional object filter
- `GET /api/scenes/:id/live` — authenticated owner WebSocket
- `POST /api/breakdowns` — projectId, brief, discipline, up to six referenceKeys, optional fixedDimensions
- `GET|PATCH /api/breakdowns/:id` — status/summary or edited rows/header
- `POST /api/breakdowns/:id/confirm` — empty JSON body; one validated batch of exact boxes
- `POST /api/breakdowns/:id/retry` — empty JSON body; runs a `failed` breakdown again with its stored brief (409 unless failed)
- `GET /api/breakdowns/price?references=n` — credits, dollars, minutes and model from the #9 price table (1 credit; 2 when reference images are read)

Breakdowns persist `working`, `draft`, `confirmed` or `failed`. The first model
call runs in the request; the read route supports polling `working`. Rows with no
verified verbatim source phrase are marked assumed. Provider/validation failures
return 503/502, never a free-text fallback. A row left `working` for more than
three minutes by an interrupted process is recovered on the next read: a model
run becomes `failed`, a confirmation is finished (objects written) or rolled back
to `draft` (scene removed). Reference images are read by the vision model only
once its provider-register row is confirmed; until then they are stored only.

Operations: add, remove, move, resize, rotate, rename, reparent, set params,
set status, set role, set asset, set material, set notes, set visible, set locked,
and set scene setting. No client operation accepts origin or provenance.
Violation codes: non-finite, non-positive-size, out-of-bounds, missing-parent,
parent-cycle, overlap, document-size, object-count, duplicate-id, invalid-operation,
object-locked, structure-locked, stair-geometry, invalid-reference (a lens
setting naming an object that does not exist).
Disciplines: stage, film, game, architecture, interior. Register new kinds and
settings via the shared registries, not a second schema. **All lengths are metres.**

See [scene foundation](docs/scene-foundation.md) for coordinates, overlap policy,
limits, recovery rules, extension points, test placement and outstanding design
and live-provider validation. Studio is at `/studio` and `/studio/:id`, alongside
existing project chats. No scene edit spends model credits.

### Takes (#10)

- `GET|POST /api/scenes/:id/takes` — tree without snapshots (number, name, author, time, summary, parent, Current, Approved) / save a take
- `GET|PATCH /api/takes/:id` — take with its snapshot / rename or attach a thumbnail key under `users/{you}/`
- `POST /api/takes/:id/restore` — replace the working scene through the scene Durable Object (validator and lock rules run); Current moves only if accepted
- `POST /api/takes/:id/branch` — restore, then save a new child take
- `POST /api/takes/:id/approve` — one Approved per scene
- `GET /api/takes/:id/diff/:other` — moved, resized, swapped, added, removed, with the one-line summary

A take is the scene JSON at that moment; assets are referenced by R2 key and
never copied. `createTake` (in `worker/services/takes.ts`) is the only writer
of the `takes` table; creating a scene creates Take 1, and a scene without a
take is backfilled on first list. `scene.settings.takes` holds `currentTakeId`,
`approvedTakeId` and the contact-sheet `camera`; a restore keeps the live value.
The one-line change is written in code (for example "lowered ring truss 1.5 m");
moves and size changes under 0.05 m are not listed. Takes never start a
generation job. Panel: `T` (top bar, command palette), `⇧T` saves a take.

### World layer (#12)

A world is a scene object of kind `world` in the World group: a Gaussian-splat
environment around the set. Overlap and bounds checks are off for the kind, and
the server tags every world "visual only" whoever writes it; world file keys
must be under the owner's `users/{id}/`.

- `POST /api/scenes/:id/worlds` `{source: text|image|panorama|blockout, prompt?, quality, referenceKey?, worldId?, name?}` — rate-limited. Returns 202 with `{job, world}`: one `generation_jobs` row of kind `world` through `insertJob`, and one queue message. Returns 503 "not configured" when `WORLDLABS_API_KEY` is unset (MESHY_API_KEY is never read), and 503 while the World Labs register row is unconfirmed. Retry is `POST /api/jobs/:id/retry`.
- `GET /api/scenes/:id/worlds/estimate` — Draft and Final from the price table, in credits and dollars. Draft is 13 credits, Final is 124 ($2.48, the reported maximum per world); both are provisional.
- `POST /api/scenes/:id/worlds/scans` `{key, name?, capturedAt?, location?, pointCount?, worldId?}` — records an uploaded splat as a Scan world, with no provider call.

The World API adapter (`worldlabsWorld` in `worker/services/adapters.ts`) stores the splat (SPZ, as returned; Draft keeps the 500k tier, Final full resolution), the collider GLB and the mesh GLB under `users/{u}/worlds/{world}/{job}/`, lists them in `output_keys`, and writes the node's params through the scene Durable Object. On failure it writes the provider's reason. "From blockout" sends the scene's current boxes (`worker/services/worldLayout.ts`) as text, because the API has no layout input.

Client: Spark 2.x draws each world's splat beside the mesh objects, with a splat/mesh legend. "Show collider" draws the collider as a wireframe. Exposure (stops) and tint change the splat only, and the clip box cuts the world away outside it. Point budgets (`shared/world.ts`): 500,000 for Draft, 2,000,000 for Final, 150,000 for the phone layout (≤ 640 px). Above budget a world loads at reduced level of detail; below a quarter of the budget it shows "not loaded" with its point count. These are not yet measured on a phone GPU. The World Inspector always shows "Lighting in a world is baked. Lights you add affect mesh objects only." Scan upload runs the stages Checking file → Uploading splat → Adding to scene → Done, and ends in a result card with the capture date and location the designer enters. Add a world with "+ World" in the Outliner.

### Command rail (#11)

- `POST /api/scenes/:id/commands/propose` `{instruction, mentions?}` — rate-limited (`RL_GENERATION`); calls Workers AI (`@cf/meta/llama-3.1-8b-instruct`, JSON mode) and returns `{revision, rows, discarded}`. Rows are `operation` (object, before/after values, `credits`, `free`), `choice` (an ambiguous phrase and its candidate objects) or `blocked` (the shared validator's typed violation as the reason). Nothing is saved. A failed or unusable model reply is 503 with no rows; there is no fallback guess.
- `POST /api/scenes/:id/commands/apply` `{instruction, calls}` — re-plans and prices the selected calls against the scene as it is now (costs, before values and provenance from the client are ignored; unknown fields are 400), sends the operations as one batch with source `rail`, starts one job per regenerate row through the jobs service, saves one take with `createTake`, and records a `scene_commands` row with the batch revision. 422 with the violation if any call is refused; 503 before any write if a regenerate provider is not configured.
- `GET /api/scenes/:id/commands` — the last 50 rail commands.
- `POST /api/commands/:id/undo` — rebuilds the scene before the batch from the latest earlier take plus the operation log, and sends the inverse (position, size, rotation, material, removed/added objects) as one new `rail` batch. A second undo is 409, as is a command whose batch has left the capped log. Credits spent on regenerate rows are not refunded.

Tools (`shared/scene-tools.ts`, lengths in metres, rotations in degrees):
`move`, `resize`, `rotate`, `set material`, `add` (a grey blockout primitive),
`remove` wrap the matching scene operation and are free; `regenerate` starts a
new candidate for an object (draft or final) and is priced from
`worker/services/pricing.ts`. Each tool has a strict zod schema and a
hand-written JSON Schema that a test keeps in agreement; the model and the
apply route read the same registry. Client: the rail is one input line at the
bottom of the viewport (`C` or the command palette); `@` picks an object, `/`
lists the palette's actions, checked rows draw a dashed ghost, and Apply writes
a Console line with an undo link.

### Blockout (#7)

An `opening` may carry `type: "door" | "window"` and, for a door, `hinge: "left" | "right"` and `swing: "in" | "out"`, set in the Inspector. All three are optional; the lenses fall back to the name and sill height when `type` is absent.

Grey primitives at true scale, drawn in a plan and perspective split. Nothing in
Blockout calls a model, writes a `generation_jobs` row or shows a cost.

| Kind | Params (strict, positive metres) | Overlap | Notes |
| --- | --- | --- | --- |
| `wall` | `{}` | yes | box |
| `platform` | `{deckThickness}` | yes | box; deck over legs/base |
| `stair` | `{riser, going}` | yes | steps climb along +z; `round(height / riser)` steps must fit the depth (`stair-geometry`) |
| `ramp` | `{}` | yes | wedge rising along +z; slope = height / depth |
| `opening` | `{}` | no | void inside its parent wall (`parentId`); sill = elevation |
| `column` | `{}` | yes | box |
| `volume` | `{}` | no | translucent massing volume |
| `figure` | `{}` | no | 1.75 m human proxy, group `people` |

Size is `width × depth × height`; elevation is `position.y − height / 2`.
All kinds check bounds. `scene.settings.blockout` (strict, via `set scene setting`
only): `structureLocked` (boolean), `centreLine` (CL, x in metres), `settingLine`
(SL, z in metres), `northAngle` (degrees, 0–360). Defaults: unlocked, CL and SL
through the origin, north up the plan.

**Lock rule** (in `applyOps`, so it runs in the scene Durable Object for every
writer): with `structureLocked` on, or the object's `locked` flag on, `move`,
`resize`, `rotate`, `reparent`, `set params` and `remove` are refused with the
typed violation `structure-locked` or `object-locked` (422). Rename, set role,
set asset, set status, set material, set notes, set visible and set locked stay
allowed. Scene replacement (`PUT /api/scenes/:id`) sends only the operations that
change something, so unchanged locked objects do not block it.

Footer geometry comes from `shared/blockout-geometry.ts`: footprint area is the
union of the plan extents of all primitives except openings and figures; tallest
point is the highest box top; snapping is 0.1 m grid and 0.2 m edge tolerance.

Shortcuts: ⇧W wall, ⇧P platform, ⇧S stair, ⇧R ramp, ⇧O opening, ⇧C column,
⇧V volume, ⇧F figure, Esc stops drawing; all are in the command palette.

The discipline lenses (film cameras and shot list, stage light plot and
sightlines, games metrics and walk mode, architecture plan, daylight and
schedule) are described in [lenses](docs/lenses.md). The dashboard at
`/dashboard` and the render queue at `/queue` are described in
[dashboard and queue](docs/dashboard-and-queue.md).

### Generation

- `POST /api/generate` — `Image` returns a result; `3D` and `CAD` return **202** with a `jobId`; `Video` returns 503 (see below)
- `POST /api/iterate` — refine an existing design, recording a version
- `GET /api/generate/jobs`, `GET /api/generate/jobs/:id` — poll job status
- `POST /api/animate` — 503; see below

Images are stored in R2 and returned as URLs. Nothing is returned as inline base64.

**Job lifecycle:** request → `insertJob` checks the provider register and the
adapter's secret (503 otherwise), stores `request_json` and the quoted
`cost_credits`, inserts the row (`queued`) and sends one queue message →
the consumer starts the provider task through the adapter for the message's
`kind` and `provider` (`running`, `started_at`) → the `GenerationJob` Durable
Object polls through the same adapter with backoff (progress saved, the scene's
Durable Object told so open editors update) → every returned file is copied to
R2 under its real format and content type, listed in `output_keys`, thumbnail
copied (`succeeded`, `finished_at`), or `failed` with the provider's reason.
Polling stops after 40 attempts (about 36 minutes).

The queue body is a union on `kind`: `prompt` (whole-prompt 3D/CAD from
`/api/generate` and `/api/iterate`), `object` (one scene object, #9) and
`world` (#12). Adapters are registered per kind and provider in
`worker/services/adapters.ts`; only the Meshy adapters read `MESHY_API_KEY`.
The provider id is stored on every job row. A user may have 4 provider tasks
running (`RUNNING_CAP`); further messages are re-queued with a delay, not
failed. Start failures retry 3 times (`MAX_START_ATTEMPTS` = `max_retries`),
with a longer delay when the provider is busy.

**Dress (#9).** One job row and one queue message per object per run; no
request creates a job for the whole scene.

- `GET /api/dress/options` — providers with availability, the Draft/Final provider mapping, the credit unit
- `POST /api/scenes/:id/estimate` — `{objects:[{objectId, quality, provider?}]}` → per-object and total credits and minutes
- `POST /api/scenes/:id/dress` — `{objectId, quality, provider?, prompt?, referenceKey?}` → 202 job
- `POST /api/scenes/:id/dress-all` — `{objects:[...]}` → 202 `{batchId, jobs, totalCredits}`; refused whole if any provider is unavailable
- `GET /api/scenes/:id/jobs` — every job for the scene and credits spent
- `GET /api/scenes/:id/objects/:objectId/candidates` — the latest four
- `POST /api/jobs/:id/choose` — scene operation `set asset` + `set status` (draft/final); never moves or resizes; provenance becomes "visual only" on the server
- `POST /api/jobs/:id/retry` — `retryJob`: new row from `request_json`, `superseded_by` on the old row
- `POST /api/jobs/:id/regenerate` — another candidate with a new seed (`regenerateObject`, also used by #11)
- `POST /api/jobs/:id/measure` — `{triangleCount, bbox}` measured by the client; null until posted

`worker/services/pricing.ts` holds the credit unit (about US$0.02) and the price
table keyed by kind, provider and quality; it is the only price table. Draft and
Final both map to Meshy by default (Draft = preview, Final = preview + refine);
a per-object provider override is accepted. Prices stay provisional while the
providers' register rows are unconfirmed. The object prompt is built from the
Blockout role, `scene.settings.dress.style`, the material and the box
proportions, within 600 characters. `scene.settings.dress.triangleTarget` sets
the budget bar (default 500,000).

**Video and animation are unavailable.** The Express implementation ran an ffmpeg `zoompan` filter over a still image — a Ken Burns pan, not AI animation — and there is no ffmpeg on Workers. Rather than reproduce a feature that never did what its button implied, both endpoints return 503 with an explanation until a real image-to-video provider is wired up.

### World layer (#12)

A world is a scene object of kind `world` in the World group. The server tags
every world "visual only". **Lighting in a world is baked. Lights you add affect
mesh objects only.** This row is shown in the inspector in every state.

- `GET /api/scenes/:id/worlds/estimate` — Draft and Final in credits and dollars from the price table; no provider call
- `POST /api/scenes/:id/worlds` — `{source: text|image|panorama|blockout, prompt?, quality, referenceKey?, worldId?, name?}` → 202 `{job, world}`; 503 "not configured" without `WORLDLABS_API_KEY`
- `GET /api/scenes/:id/worlds/:worldId/jobs` — the world's runs, newest first (retry the failed one with `POST /api/jobs/:id/retry`)
- `PUT /api/worlds/scans/upload?filename=` — streamed splat upload (ply, spz, splat, ksplat, sog)
- `POST /api/scenes/:id/worlds/scans` — `{key, name?, capturedAt?, location?, pointCount?, flipY?, worldId?}` registers an upload as a Scan world; the point count is read from the file header when it can be
- `GET /api/assets/*` answers `Range` with 206 for splat paging

Placement: the splat and collider share one frame, scaled by the World API's
`metric_scale_factor`, raised by its `ground_plane_offset` and turned 180° about X
for y-down files (`flipY`, on by default). See `docs/world-layer.md`.

### Review links (#19)

- Owner (session): `POST/GET /api/scenes/:id/review-links`, `DELETE /api/review-links/:id`, `GET/PUT /api/scenes/:id/viewpoints`, `GET /api/scenes/:id/review` (threads and decisions), `GET /api/review-status` (latest decision per scene, links awaiting a decision, unresolved comments)
- Anonymous, under `/api/review/:token/`: snapshot, unlock, comments, decision, assets (only keys referenced by the link's snapshot), live (presence over the scene Durable Object; scene operations are refused)
- Until takes (#10) exist a link freezes the scene revision it was created from. See `docs/review-links.md`.

### Handoff packages (#20)

- `POST /api/scenes/:id/exports/plan` — file tree, sizes, exact / visual only labels and warnings, writing nothing
- `POST /api/scenes/:id/exports` — `{kind: previs|stage|engine|bim, options: {target?: ue5|unity6|godot4}}`, 202 with a package id; one queue message per file on the generation queue (`kind: "export"`)
- `GET /api/exports/:id`, `GET /api/exports/:id/files/*` — status and downloads, owner only
- Files land in R2 under `users/{userId}/exports/{packageId}/`. Exports call no provider and spend no credits. Formats, badges and the spike record are in `docs/handoff-packages.md`.

### MCP server (#21)

- `POST /api/mcp` — remote MCP server (Streamable HTTP, protocol 2025-06-18, JSON responses, stateless). Tools: `list_scenes`, `get_scene`, `get_object`, `changes_since`, `submit_ops` and the operation tools in `shared/scene-tools.ts`. Lengths are metres; provenance is derived by the server.
- `GET /api/live-links?sceneId=` — Live link state for Blender, Unreal Engine and Unity. See `docs/mcp.md`.

### Image to blockout (#22)

- `POST /api/scenes/:id/image-layouts` (503 "not configured" until a host adapter exists), `GET /api/scenes/:id/image-layouts/:jobId`, `POST /api/scenes/:id/image-layouts/:jobId/apply`
- The result is a draft layout from one image, **not measured space**; every object created from it is "visual only". See `docs/image-layout.md`.

### Parts and materials (#23)

- `POST /api/scenes/:id/materials/init`, `POST /api/scenes/:id/materials/replace` (`dryRun` returns the count). The palette lives in `scene.settings["parts-materials"]`; all other part and material edits go through `POST /api/scenes/:id/ops`. See `docs/parts-materials.md`.
- Split into parts (#32): `GET|POST /api/scenes/:id/objects/:objectId/split[/estimate|/jobs|/:jobId/cancel]`. Job kind `segmentation` on Tripo; refused with 503 until a `segmentation` price row exists.
- Image to layout host (#31): SAM 3D Objects on a RunPod worker (`gpu/sam3d`), adapter `worker/services/sam3d.ts`. It needs `SAM3D_ENDPOINT`, `SAM3D_API_KEY` and `PUBLIC_ORIGIN`, and a confirmed `sam3d` register row. The host reads and writes files only through signed `/api/host-files/` URLs. Cancel: `POST /api/scenes/:id/image-layouts/:jobId/cancel`. See `docs/image-layout.md`.

### Build sheet (#24)

- `GET /api/scenes/:id/objects/:objectId/build-sheet` — sheet for exact `platform`, `stair` and `stepped_platform` objects; `blocked` for visual-only objects, `unavailable` for other kinds
- `PATCH …/build-sheet/dimensions/:key {checked}`, `POST …/build-sheet/rebuild-exact` (free; replaces the object through scene operations)
- `…/build-sheet.csv` (cut list in mm), `…/build-sheet.pdf` (A3 drawing, exploded view, cut list); both state exact or visual only and mark unchecked dimensions. `…/build-sheet.step` is a STEP AP214 solid in mm for exact pieces, written in the Worker. No job, queue message or provider call. See `docs/build-sheet.md`.

### Providers (#8)

[docs/providers.md](docs/providers.md) is the provider register: per provider or
model, what it is used for, the primary source read and when, what the terms
allow for delivering, storing and re-serving output, the confirmed price and a
status (`confirmed`, `unconfirmed`, `blocked`). `worker/services/providers.ts`
mirrors it as a typed constant; `generation_jobs.provider` is bound from its id
union, and `assertProvider` refuses with 503 before a job row is inserted.

**Rule: no provider adapter is merged into the Worker until its id has a row
with status `confirmed`.** Meshy shipped before the register and keeps running
while its row is `unconfirmed`; it is refused if the row becomes `blocked`.
Generated output is always "visual only", never "exact".

### Assets

- `POST /api/assets` — upload to R2 (binary body, `Content-Type` sets the type)
- `GET /api/assets/*` — download; keys are namespaced per user and checked against the caller. Answers `Range` with 206 so the splat renderer can page large files
- `PUT /api/worlds/scans/upload?filename=x.spz` — one streamed splat upload (`ply`, `spz`, `splat`, `ksplat`, `sog`). `Content-Length` is required (411 without it), the body is piped to R2 unbuffered, and a file over 100 MB is refused with 413 "Splat files can be at most 100 MB". The mechanism and limit are recorded on #12: 100 MB is the Workers request body limit on Free and Pro

### Billing

- `GET /api/stripe/products`, `GET /api/stripe/prices`
- `POST /api/stripe/checkout` — customer and email come from the session
- `POST /api/stripe/portal` — scoped to the caller's own `stripe_customer_id`; any `customerId` in the body is ignored
- `POST /api/stripe/webhook` — the only writer of subscription state

Tiers map from Stripe **price lookup keys**: set `concept`, `studio`, or `production` on each price. Unrecognised keys, and any status other than `active`/`trialing`, fall back to the free tier.

## Plans

| Plan       | Includes                             |
| ---------- | ------------------------------------ |
| Concept    | Image renders, limited CAD           |
| Studio     | High-fidelity images, full CAD       |
| Production | Team collaboration, priority support |

## Design System

See [docs/design-system.md](docs/design-system.md) for the house rules, tokens, shared components and test placement.

## Legacy Express server

`server/` holds the previous Express implementation, retained as a reference while the migration is verified. It is not deployed, and `npm run dev`/`npm run deploy` do not use it (`dev:legacy` and `build:legacy` do).

It should be deleted once the Workers backend is confirmed in production. Doing so also allows dropping `passport-twitter`, which is unmaintained and is the only source of a critical advisory in the dependency tree (xmldom, CVE-2021-21366); the Worker's X sign-in uses OAuth 2.0 directly and does not need it.
