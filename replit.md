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
│   └── billing.ts        # Stripe checkout, portal, products, webhook
├── services/
│   ├── generation.ts     # Workers AI, prompt building, R2 storage
│   ├── meshy.ts          # Text/image-to-3D provider
│   └── stripe.ts         # Stripe REST client, webhook verification
├── durable/
│   └── GenerationJob.ts  # Polls a long-running 3D job via alarms
├── queue.ts              # Queue consumer: starts provider tasks
└── test/                 # Vitest suites (workers pool)
client/src/               # React app (unchanged structure)
shared/schema.ts          # Types shared by client and worker
shared/scene.ts           # Scene schema, kind/settings registries, operations, geometry
shared/breakdown.ts       # Brief rows, source verification, deterministic layout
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
- `GET /api/breakdowns/price` — unavailable until #9 supplies a price

Breakdowns persist `working`, `draft`, `confirmed` or `failed`. The first model
call runs in the request; the read route supports polling `working`. Rows with no
verified verbatim source phrase are marked assumed. Provider/validation failures
return 503/502, never a free-text fallback.

Operations: add, remove, move, resize, rotate, rename, reparent, set params,
set status, set role, set asset, set material, set notes, set visible, set locked,
and set scene setting. No client operation accepts origin or provenance.
Violation codes: non-finite, non-positive-size, out-of-bounds, missing-parent,
parent-cycle, overlap, document-size, object-count, duplicate-id, invalid-operation.
Disciplines: stage, film, game, architecture, interior. Register new kinds and
settings via the shared registries, not a second schema. **All lengths are metres.**

See [scene foundation](docs/scene-foundation.md) for coordinates, overlap policy,
limits, recovery rules, extension points, test placement and outstanding design
and live-provider validation. Studio is at `/studio` and `/studio/:id`, alongside
existing project chats. No scene edit spends model credits.

### Generation

- `POST /api/generate` — `Image` returns a result; `3D` and `CAD` return **202** with a `jobId`; `Video` returns 503 (see below)
- `POST /api/iterate` — refine an existing design, recording a version
- `GET /api/generate/jobs`, `GET /api/generate/jobs/:id` — poll job status
- `POST /api/animate` — 503; see below

Images are stored in R2 and returned as URLs. Nothing is returned as inline base64.

**3D job lifecycle:** request → job row (`queued`) → queue consumer starts the Meshy task (`running`) → a Durable Object polls with backoff → model copied to R2 (`succeeded`) or `failed`. Jobs give up after roughly 20 minutes.

**Video and animation are unavailable.** The Express implementation ran an ffmpeg `zoompan` filter over a still image — a Ken Burns pan, not AI animation — and there is no ffmpeg on Workers. Rather than reproduce a feature that never did what its button implied, both endpoints return 503 with an explanation until a real image-to-video provider is wired up.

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

### Build sheet (#24)

- `GET /api/scenes/:id/objects/:objectId/build-sheet` — sheet for exact `platform`, `stair` and `stepped_platform` objects; `blocked` for visual-only objects, `unavailable` for other kinds
- `PATCH …/build-sheet/dimensions/:key {checked}`, `POST …/build-sheet/rebuild-exact` (free; replaces the object through scene operations)
- `…/build-sheet.csv` (cut list in mm), `…/build-sheet.pdf` (A3 drawing); both state exact or visual only and mark unchecked dimensions. `…/build-sheet.step` is unavailable. No job, queue message or provider call. See `docs/build-sheet.md`.

### Assets

- `POST /api/assets` — upload to R2 (binary body, `Content-Type` sets the type)
- `GET /api/assets/*` — download; keys are namespaced per user and checked against the caller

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

- Primary: Blue (#3B82F6)
- Accent: Teal (#22D3BB)
- Neutral grays, full dark mode support

## Legacy Express server

`server/` holds the previous Express implementation, retained as a reference while the migration is verified. It is not deployed, and `npm run dev`/`npm run deploy` do not use it (`dev:legacy` and `build:legacy` do).

It should be deleted once the Workers backend is confirmed in production. Doing so also allows dropping `passport-twitter`, which is unmaintained and is the only source of a critical advisory in the dependency tree (xmldom, CVE-2021-21366); the Worker's X sign-in uses OAuth 2.0 directly and does not need it.
