# Scene foundation (#2, #3, #5, #6)

The roadmap in #2 remains open. This implementation covers its scene document,
Studio workspace and brief breakdown, not the other Phase 1–5 features.

## Coordinates and validation

All saved lengths are metres. The coordinate system is right handed, Y up, with
origin at the footprint centre at floor level. Position is the centre of a box.
Rotation is degrees about X, Y, Z, applied in that order (`ZYX` Euler in Three.js).
Parent links organise the outliner; transforms are world-space, not inherited.
`set-design` and `stage-design` default to stage; the other categories map to film,
architecture and interior. Game is explicit. After creation use scene.discipline.

Every write passes `validateScene`. Overlap uses conservative world axis-aligned
bounds after rotation. Two sibling objects in the same group may touch, but may
not intersect with positive volume. Parent/child and cross-group intersections
are allowed (a figure can stand on a platform). Bounds checks still apply to all
boxes, including hidden ones. Validation refuses the whole batch.

Limits are **application budgets**, not claims about maximum platform capacity:

- 1,000,000 UTF-8 bytes per scene; 500 objects.
- At most 1,000 operations per batch, permitting a full 500-object replacement.
- 100 recent log entries, trimmed to a 1 MB budget, retaining the most recent entry.
- 100 concurrent WebSockets per scene; hibernation API used.

Cloudflare's [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
state a 2,000,000-byte row limit. [SQLite DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
state an 8 MB combined key/value limit. These were checked against Cloudflare's
published documentation source on 4 December 2026. Scene and log values leave
headroom; object count bounds quadratic overlap validation.

## Persistence and live edits

One SceneGraph Durable Object serialises all writes to a scene. D1 snapshot and
operation log commit in one D1 batch; a cache is retained in DO storage. D1 wins
on recovery. There is no cross-system transaction claim: a failed DO cache write
after a successful D1 commit does not reject an accepted edit. No successful
operation is acknowledged before its D1 snapshot and log are saved.

Client batches carry baseRevision. Stale batches return 409. Geometry failures
return 422 with typed details. Syntax, unknown fields/kinds/settings, and
client-supplied origin/provenance return 400. Routes require a session and owner,
returning 404 for other owners. All asset keys must be under users/{owner}/.
HTTP writes consume the existing 100/minute API budget. WebSocket messages use
the same serialised validator and revision check; reviewer sockets cannot write.

The WebSocket spike found Hono's secureHeaders mutates immutable DO responses.
Only secureHeaders is skipped on the exact scene live path for WebSocket upgrades;
auth and baseline rate limiting remain. Ordinary DO HTTP responses are copied to
mutable Responses before Hono adds security headers. The upgrade passed in the
Workers pool and wrangler dev. Two-connection broadcasts and reviewer refusal are
covered in the Workers pool. Deletion closes sockets, deletes the D1 scene/log,
and clears DO storage; project deletion clears each associated object first.

Provenance is never accepted from client input. Drawn/confirmed boxes are exact.
Server model-proposed geometry and all mesh assets (including uploads without a
generation-job record) are visual only. A measured envelope or a resize does
not certify the attached mesh. Older asset-backed exact labels are repaired on
the next committed revision, including descendants that are mesh parts; independent
authored children retain their own provenance. Removing an asset does not
automatically certify the remaining object. Exact rebuilds use authored geometry.

## Extension points

`shared/scene.ts` exports `registerKind(name, {params, bounds, overlap})` and
`registerSceneSetting(key, zodSchema)`. Register additions in modules imported by
both client and Worker; do not depend on a single isolate's runtime registration.
Only box ships here and no settings keys ship here. `applyOps` is pure. New
validation rules add a named SceneViolation code. Worker services write through
`writeScene(env, userId, sceneId, batch, source, origin)`; origin is server-only.
The browser renderer registry is `objectRenderers` in viewport.tsx; mode panels
register with mode and Discipline through mode-panels.ts.

### Assumed sizes

`assumed-sizes` (`shared/assumed-sizes.ts`) records which sizes nobody gave: of
the room, and of each row of the parts list a scene was made from. One entry names
every object of its row, so 12 chairs are one part. A mark holds only while the
size still equals the assumed value, to 0.000001 m: a new size ends it, for that
object only, and undoing that size brings it back. A person can accept a size
without changing it. `openParts` lists what is still open and `countOpen` counts
parts, the room as one; neither counts axes or single objects. Objects that are
no longer in the scene are ignored. This is separate from `provenance`, which says
whether a shape is measured, not who chose the number.

Takes keep the setting. Review links do not: `reviewScene` sends only the
settings a client needs, and no export writer reads it. The simple Studio shows
it (`studio-guidance.md`, Assumed sizes). Undo covers objects, so `assumeAgain`
takes an acceptance back.

The server writes it, together with the scene's objects, so Take 1 has the same marks:

- **A parts list.** One entry for each row that still has an assumed size. A room that
  nobody gave was worked out from the parts, so its three sizes are marked.
- **A blank scene.** Each size that the request names in `assumedBounds`, only where it
  is the default (24 × 18 × 12 m) and not the project's own size.
- **The free sample** gets no marks.

A Worker from before this setting refuses every edit to a scene that holds it and
would send it to review links, so do not go back past the version that reads it.

## Brief breakdown

The JSON-mode model is @cf/meta/llama-3.1-8b-instruct with a 4096-token output
budget. [Workers AI JSON mode](https://developers.cloudflare.com/workers-ai/features/json-mode/)
lists this model and response_format json_schema. JSON mode is not a guarantee:
all returned rows/header are validated again before storage. Provider errors
return 503; malformed structured output returns 502; insufficient briefs return
422 naming missing information. Failed rows store model, duration and error.
There is no fallback to free text. The request runs synchronously; status working
and the polling read response allow a later move to a queue. Deployed latency,
failure rate and context-window testing remain outstanding, not measured locally.

References are at most six existing image assets owned by the caller. With
references, the breakdown runs on `@cf/mistralai/mistral-small-3.1-24b-instruct`
(images as data URIs in `image_url`, schema as `guided_json`, per the model
schema in the Cloudflare docs source), but only once the provider-register row
`workersai-vision` is confirmed (`worker/services/providers.ts`). Its licence page
could not be read at source on 2026-12-07, so the row is unconfirmed: references
are stored, not sent, and the price line says so. PNG, JPEG and WebP up to 5 MB
each (15 MB in all) are sent; other images are skipped. An element seen only in
an image has no source phrase, so it is tagged assumed like any other inference.
That tag, `assumed`, is about the phrase. A row's optional `assumedSize` is about
its sizes: the assumed value of each axis nobody gave. Missing means not recorded,
`{}` means checked and nothing assumed, as for listed sizes. After a model run the
server marks each axis whose value the brief does not state in the row's phrase,
after it, or in its listed line (`unstatedSizes`). It drops an axis whose size no longer matches, and a model answer
that contains the field is refused as invalid. Confirm also takes an optional
`title`, which names the scene.
Source phrases are verified as verbatim substrings and offsets recomputed,
including after edits. Unverified or missing phrases become assumed rows. Confirm
expands quantity one object per unit, including people, under the 500-object
cap. Header performer count is brief metadata, not a multiplier for people rows.

Deterministic shelf packing assigns positions; model positions are never
accepted. Without fixed dimensions the footprint is derived from current rows.
With fixed dimensions a layout which does not fit is refused with violations,
never partially saved. A scene is created only on confirm. A normal confirmation
is idempotent after completion; concurrent confirms are refused while working.

**Price.** `worker/services/pricing.ts` has two breakdown rows: `workersai` 1 credit
(Llama 3.1 8B; a 4,096-token answer plus a script page is under $0.01) and
`workersai-vision` 2 credits. `breakdownPrice(referenceCount)` returns credits,
dollars, minutes and the model; the Brief step, the Dashboard box and the Retry
button show it before any call, and the row stores `quoted_credits` and the model
that actually ran. Confirm makes no model call and is shown as 0 credits.

**Retry and recovery.** `POST /api/breakdowns/:id/retry` re-runs a failed
breakdown; the failed→working claim makes a double submit a 409, not a second
charge. A row left `working` longer than `STALE_WORKING_MS` (3 minutes) is
recovered when read (`recoverBreakdown`): an interrupted model run becomes failed
("interrupted, retry it"); an interrupted confirmation, whose scene id is now
recorded before the objects are written, is marked confirmed if the scene has
its objects, otherwise the scene is removed and the breakdown returns to draft.
No paid call is retried automatically.

The breakdown is not a `generation_jobs` row: it runs on the Workers AI binding,
not a provider secret and a polled task, so it does not fit the #9 adapter
contract. Its run fields (model, duration, error, quoted credits) stay on the
breakdown row. Deployed latency, failure rate and context-window testing remain
outstanding: they need a deployed preview with the AI binding.

## Studio and design dependency

Studio lives beside project chats at /studio and /studio/:id. Existing chat/image
flows remain available. The Three.js chunk is lazy loaded. Orbit controls, a metre
grid (up to 200 m around the origin), measured boxes and a 1.75 m viewport-only
scale helper are free of model calls. Select, shift-select, move/rotate/scale and
two-point measurement work on scene geometry. TransformControls commit on release.
Read-only viewport props need no useScene hook and emit no edits. The browser
uses GLB magic detection and shows a measured-box error fallback for OBJ stored
under .glb or unsupported compression. A real Meshy output/decoder check still
requires provider access.

Whole-scene dashboard parameters are extracted for reuse in the New scene sheet's
Advanced section. Existing project-detail parameter groups remain available.
Primitive drawing, lock enforcement, dress actions/prices, lens panels and undo
remain with #7/#9/#15–18/#11. A locked object disables gizmos and numeric transforms;
server lock violations belong to #7.

#4's private Claude Design canvas has not been read, prompt 0/1/2 artboards have
not been generated or attached, and exact canvas tokens have not been verified.
This is a functional implementation in the existing application theme, not a
claim that #4 Deliverable 1 is complete. Shared units, provenance/status/cost
components and shortcut registry provide the dependency surface for this draft.
#4 should adopt/refine these rather than create duplicate registries/components.
No fabricated price is shown; live breakdown remains explicitly unverified.

## Validation

`npm test` runs the existing Workers configuration then an independent jsdom
client configuration (`npm run test:worker`, `npm run test:client`). The existing
worker include pattern and setup file are unchanged. Pure shared modules are
tested in worker/test; DOM/hook tests live under client. `PUT` also accepts optional title, discipline, bounds and registered settings, and broadcasts a refetch marker when metadata changes. Client tests cover
optimistic rollback, live revision gaps and provenance, panel discipline choice,
shortcut collisions/typing, and unavailable costs/units.

`npm run check` checks both TypeScript targets; `npm run build` builds the client.
Local Wrangler state must be external to the checkout because this repository
tracks .wrangler artifacts. Onboarding's external config/state paths remain valid;
regenerate that config after changing wrangler.toml, then apply local migrations.
Do not reseed an existing development database without intentionally resetting it.
