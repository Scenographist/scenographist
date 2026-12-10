# Review links (#19)

A review link opens one take (#10) of a scene without an account. The owner
picks the take; by default it is the latest, and a scene with no take gets one
saved by `createTake` first. The link stores `take_id` and the take's name, and
reviewers are served the take's snapshot from the `takes` table, so later edits
and later takes do not change what the link shows.

## Routes

Owner routes use the session cookie (deny-by-default, like every app route):

| Route | Purpose |
| --- | --- |
| `POST /api/scenes/:id/review-links` | `{access: view\|comment, takeId?, expiresInHours?, password?}` → `{link, token, path}`. `takeId` must be a take of this scene (404 otherwise). The token is returned once; only its SHA-256 is stored. |
| `GET /api/scenes/:id/review-links` | Links with visit count, last opened, state, latest decision, open comments. |
| `DELETE /api/review-links/:id` | Revoke; open reviewer sockets are closed (code 4403). |
| `GET /api/scenes/:id/viewpoints?takeId=` | `{viewpoints, cameras}`: stored stops for the take (its own first, then scene-wide ones) and the take's film-lens cameras as stops. |
| `PUT /api/scenes/:id/viewpoints` | `{takeId?, viewpoints}`: replaces the take's stops in order (no `takeId`: the scene-wide stops shown on every take). |
| `GET /api/scenes/:id/review` | Decisions and comment threads for the scene, with "out of date" flags. |

The dashboard (#13) reads the review tables directly: `latestReview` on
`/api/dashboard/scenes` and `reviews` / `comments` on `/api/dashboard/needs-you`.
There is no separate review-status route.

Anonymous routes sit under `/api/review/:token/` and are authenticated by the
link-token row of the authenticator table in `worker/middleware/auth.ts`
(`worker/review/auth.ts`). Unknown tokens return 404; revoked and expired links
return 410; none returns scene data or assets.

| Route | Limiter | Purpose |
| --- | --- | --- |
| `POST unlock` | RL_REVIEW_STRICT | `{password}` → `{grant, expiresAt}` |
| `GET /` | RL_REVIEW | `{link, scene, viewpoints, ar}`: the take's snapshot, its stops (stored, then cameras), and `ar` (object id → USDZ key); counts a visit, sets last opened. |
| `GET comments` | RL_REVIEW | Threads (with `outOfDate`) and decisions. |
| `GET assets/<key>` | RL_REVIEW_ASSETS | Only R2 keys referenced by the take's objects (and their USDZ variants), under the owner's prefix. `Cache-Control: private`. |
| `POST comments` | RL_REVIEW_STRICT | New pin `{authorName, body, objectId, anchor}` or reply `{authorName, body, parentId}`. Comment links only (403 on view links). |
| `POST comments/:id/resolve` | RL_REVIEW_STRICT | Resolve a thread (keeps the first resolve time). Comment links only. |
| `POST comments/:id/reopen` | RL_REVIEW_STRICT | Reopen a resolved thread (clears `resolvedAt`; a later resolve stamps a new time) and broadcasts the threads to live viewers like resolve. Comment links only (403 on view links); an unknown token, another link's thread or a reply id is 404. Reopening a thread that is already open answers 200 and broadcasts again (idempotent); a revoked or expired link is refused by the review middleware first (410). |
| `POST decision` | RL_REVIEW | `{decision: approved\|changes_requested, note, reviewerName}`; a request for changes without a non-empty note is 400. Comment links only. |
| `GET live` | RL_REVIEW | Reviewer WebSocket (`?name=`, `?grant=`). An upgrade on a revoked, expired or unknown link is accepted and closed at once with 4403 and the refusal message, because browsers report a refused handshake only as 1006, like a dropped connection, and the page would keep reconnecting. A plain request is still 410 or 404. |

Review requests never spend RL_DEFAULT. The review limiters key by link id plus
`cf-connecting-ip`, so reviewers behind one address share a link's budget but not
the web app's. Limits (wrangler.toml): strict 10/60 s, reads 120/60 s, assets
600/60 s. The assets floor is set by the acceptance case of a 60-mesh take opened
by three reviewers behind one address (180 reads plus snapshots).

## Passwords

The password is checked once, by `unlock`, with bcrypt (cost 10, roughly
60–100 ms CPU) on the strict limiter. Success returns an HMAC grant signed with
`SESSION_SECRET`, naming the link and a 12-hour expiry. Later requests send it as
`X-Review-Grant`, or `?grant=` where a header cannot be set (asset URLs, the
WebSocket). No other anonymous request runs bcrypt. A grant for one link does
not open another.

## Comments, pins and "out of date"

A pin stores the object id and the anchor in that object's local space, in
metres (the viewport converts the hit point with the object's world matrix;
objects carry no scale). Pin numbers count up per link. A pin is "out of date"
when the pinned object's kind, params, position, size, rotation, asset, material
or status differs between the link's take and the scene's latest take (highest
take number), or the object no longer exists there. Unsaved edits do not mark
pins out of date until they are saved as a take.

## Journey-stop comments (#138)

Not the camera stops below. A comment can name a journey stop by the stable
`stopId` of #133's saved experience plan (`settings["lens-experience"]`,
`routes[].stopIds`) instead of, or as well as, an object pin. The stop must
exist in the link's take (400 otherwise); replies store none. The column is
`review_comments.stop_id` (migration 0020; NULL for older comments, so a
previous Worker ignores it).

Each thread carries `stop: { id, routeId, routeName, number, zoneId,
zoneName, latestNumber, removed, moved } | null` (`shared/review-stops.ts`).
`number` and `zoneName` come from the comment's own take and never change, so
the archived context survives; `latestNumber` is the same id's position in
the scene's latest take, null with `removed: true` when that take no longer
has it. Reordering (`reorderExperienceStops`) keeps each revisit's own zone.
Reviewers pick a stop with the "Journey stop to comment on" list
(`client/src/components/review/stop-comment.tsx`); the owner's review
section shows "Stop 2 · Immersive room / Exit · now stop 3".

Every thread also carries `takeId`, the take its link pinned. Each `stop` carries
`sourceTake` and `latestTake` as `{ id, number, revision }`, where `revision` is
the take's scene revision. `stopFocusTarget(stop)` (`shared/review-stops.ts`)
is the pure answer for "compare with the revised take":

| `state` | Meaning | `revised` |
| --- | --- | --- |
| `current` | The comment's take is the latest take | null: focus the stop in the source take |
| `same` | A newer take has the stop at the same number | `{ take, number }` |
| `moved` | A newer take has it at another number or route | `{ take, number }` |
| `removed` | The newer take dropped it | null: only the archived source take shows it |

`source` always keeps the archived take, number and zone, so a removed stop
never loses its context. The comparison is the source take against the latest
take, not take by take: a stop that moved and later moved back reads `same`.

Handoff join key (S02's installer sheet, `visitorRouteCsv`): `(sourceTake.id,
stopId)` names the row the comment was made against, and `(latestTake.id,
stopId)` names the current row. A removed stop has no current row.

### Walkthrough and comparison (#138)

A saved journey adds a numbered walkthrough. Arrow/number commands select a
stable stop ID; the viewport shows a calculated overview of its zone polygon.
This is not an eye-level waypoint, a verified sightline or a crowd/safety result.
Selection also uses a textual label, current-step state and a dashed zone edge.
Camera viewpoints remain available separately; scenes without a plan retain
existing viewpoint navigation.

**Compare a revised take** accepts an existing owner-issued review URL for a
different saved take of the same scene. It uses that link's ordinary anonymous
snapshot/asset endpoints, password grant and authenticated WebSocket lease.
An old pinned link does not publish future takes automatically. No new take-ID
lookup endpoint, sharing permission, migration or token persistence is added.
The owner must give the reviewer the revised link; a revoked/expired/incorrect
link cannot authorize comparison.

The source thread collection remains authoritative. Its IDs, source take,
number, resolution and replies are not copied or rewritten. Comparison matches
by stable stop ID and explicitly labels the source and compared numbering;
revisits remain distinct. Missing stops report absence rather than selecting the
visit now occupying their old number. Source writes/decisions are disabled
while comparing; returning to source restores the selected stop and focus.
Existing unsent source forms stay mounted. Reopen remains the existing #161 UI
and thread contract, unchanged by this feature.

Both capabilities retain their original lifetime. Revoking/expiring the source
removes the whole review, including the revised snapshot. Revoking/expiring the
comparison removes its snapshot and returns to the still-authorized source.
Password grants belong to their own link. Cancelled/superseded requests cannot
restore a late snapshot. Private #149 owner design sign-off and physical-phone
acceptance remain separate from Chromium/axe; device evidence belongs to #147.

Regression commands:

```sh
npm run check
npm run test:client -- client/src/components/review --maxWorkers=1
npm run test:worker -- worker/test/review.test.ts worker/test/review-stops.test.ts worker/test/review-stop-sheet.test.ts --maxWorkers=2
SCENOGRAPHIST_E2E_PORT=50640 npx playwright test tests/e2e/review-journey.spec.ts tests/e2e/review-expiry.spec.ts --max-failures=1
```

The three-stop fixture is the existing saved preset: a source comment at
`stop-immersive` (stop two), a revised take keeping stop two at desktop width, and another reordering it
to stop three at phone width, both moving its zone. Tests preserve the original thread and frozen snapshot, verify native
viewport movement/inputs and both already-open phone capabilities, and run
whole-page default axe at 1440×900 and 390×844. Screens/traces stay private;
software rendering and emulated widths are not real-phone evidence.

## Stops

Stops belong to a take (`review_viewpoints.take_id`) or, with a NULL take, to
every take. Film-lens cameras (#15) in the take are added after the stored stops
at read time: the camera's position, looking down its axis to its focus
distance, with its vertical field of view, named "<camera>, <focal length> mm".
Studio edits stops with `ViewpointEditor`
(`client/src/components/review/viewpoint-editor.tsx`).

## Presence

The scene's Durable Object accepts reviewer sockets with role `reviewer`
(at most 12 per link; the 13th is refused with 503 and a stated reason).
Reviewers send `{type:"presence", name?, camera?:{position,target}}`; the object
relays it to the other reviewers on the same link, sends the current peers on
connect (`presence-state`) and `{type:"leave", sid}` on close. Anything else from
a reviewer, including a scene operation batch, is refused with a 403 message and
changes nothing. Comment and decision writes are relayed to that link's
reviewers. Scene operation broadcasts are not sent to reviewer sockets: they look
at a frozen take.

## Client

`/review/:token` renders before the session check and outside the app shell: a
header with scene name, take name and date, the reviewer-name field and the names
of others present; the read-only viewport (labelled camera markers for others,
numbered pins); guided stops along the bottom (arrow keys via the shortcut
registry); a thread list with reply and resolve, and Reopen on resolved threads (shown with "Show resolved"; a failed reopen is explained on the thread and the button reads Retry; only the thread text of a resolved thread is faded, so that error and the button stay at full contrast); the decision bar on comment
links; objects with their exact / visual only tag and size. Below 768 px the
viewport is full screen, stops are a swipe row and comments open in a bottom
sheet. "View in your space" appears only when dress (#9) stored a `.usdz` key in
`generation_jobs.output_keys` for an object's asset in the take. On the phone
layout the world layer (#12) uses `PHONE_POINT_BUDGET` from `shared/world.ts`;
the review page sets no budget of its own.

The share sheet (`client/src/components/review/share-sheet.tsx`) replaces the
project page's Share dialog and is registered as "Share for review" (mod+shift+S).
It lists the scene's takes, newest first, and pins the latest unless another is
picked.

## Outstanding

- The viewport picks the world layout from its own width (640 px) while the
  review page switches to the phone layout below 768 px; the viewport needs a
  layout prop so the phone budget applies on every phone-layout review.
- The viewport's `goTo` takes a pose without fov, so camera stops keep the
  viewer's field of view.
- Claude Design prompt 13 artboards have not been produced.
- Whether comment links should require an email check is still open; today a
  typed name is enough, behind the strict limiter.

### Share-sheet feedback

Copy feedback is based on clipboard success. A denied/unavailable clipboard leaves the created URL selectable and does not claim it was copied. Take and link query errors expose Retry; link creation waits for the take list. Revoke errors are visible and do not silently remove the link.

## Thread state contract for #161 and #138

Resolve and reopen mutate the existing root thread; they do not create a new
thread, pin, reply or take. Both accept an empty POST body under the existing
link-token/password-grant authenticator and strict review limiter:

- `POST /api/review/:token/comments/:cid/resolve` preserves the first
  `resolvedAt` until a reopen.
- `POST /api/review/:token/comments/:cid/reopen` sets `resolvedAt` to `null`.
  A later resolve records a fresh timestamp. Repeating either action is
  idempotent with respect to thread data and still broadcasts.
- Both return `{ threads: Thread[] }` and broadcast
  `{ type: "comments", threads: Thread[] }` to reviewers of the same link.
  Clients replace their thread collection with that payload; the second viewer
  does not need to reload or poll comments to see the change.

The existing `id`, `linkId`, `pinNumber`, `objectId`, local-space `anchor`,
`authorName`, `body`, `createdAt` and `replies` remain unchanged across the cycle.
`outOfDate` is derived against the latest saved take, independently of resolution.
The list remains link-scoped: another link's root or a reply ID gets 404;
view-only links get 403 before lookup. Revoked/expired links get 410 before the
mutation; a protected link still needs its valid password grant.

Stop threads (#212, #223) use the same contract: resolve and reopen update only
`resolved_at`, so `stopId`, `takeId` and the derived `stop` carry (own-take
`number`, `latestNumber`, `moved`, `removed`) are unchanged by the cycle.

`tests/e2e/review-reopen.spec.ts` exercises the actual local D1/DO path in two
anonymous browser contexts: keyboard resolve–reopen–resolve, live frames and
second-viewer UI without extra comment reads/navigation, stable thread/reply
identity and timestamps, view-only refusal, and persistence after reload. A
390 px desktop Chromium emulation case injects one explicit synthetic 503 before
retrying the real endpoint, verifying the failed attempt leaves data resolved
and the named Retry is keyboard-operable. Two #138 cases follow:

- **Revoke during a held request.** A Reopen is held in flight while the owner
  revokes the link. The open page closes in place over the WebSocket, the
  released request gets 410 from the Worker, and the owner still reads the
  thread as resolved with its original time.
- **Stop thread across frozen takes.** A comment on `stop-immersive` in take one
  reads "Stop 2 · Immersive room / Exit · now stop 3" after take two reorders the
  route. Keyboard resolve and reopen update a second viewer live, and a reload
  of the reviewer's page shows the same thread id, stop id and label.

The Tab path from the resolved filter now passes through the keyboard pin
composer (#137) before Reopen, matching visual order. This is desktop Chromium
emulation, not physical-phone or spoken assistive-technology evidence.

## Unsent stop comments (#138)

A stop comment that is posting, or was refused, stays tied to the stop it was
written for. While it is unsent, the walkthrough (arrow and number keys, stop
buttons) moves the view but not the comment; a status line names the target
("Posting to Stop 2 · …", "Not posted · Retry posts to Stop 2 · …"). Only the
form's own *Journey stop to comment on* control retargets it, and clearing the
text releases it. Once a comment is stored, the form follows the walkthrough
again. Covered by `tests/e2e/review-stop-submit.spec.ts` and
`client/src/components/review/stop-comment.test.tsx`.

While a revised take is compared, writing waits for the source take (the form
is disabled) but keeps its text, its target and its status line. The
walkthrough can select a stop only the revised take has; the form keeps naming
the last stop chosen in the source take, and leaving the comparison (Return to
source take, or the compared link revoked or expired in place) selects that
stop again and focuses it when focus would otherwise be lost. Comments are
always written against the pinned source take. If the *source* link expires or
is revoked, the whole review closes in place, unsent text included: there is no
link left to post to. Covered by `tests/e2e/review-compare-submit.spec.ts`.

Unsent text lives only in the open page. A comparison adds no history entry,
so browser Back from a review (comparing or not) leaves it without a prompt and
discards an unsent or refused comment; nothing is stored, and Forward reopens an
empty form. Whether to warn or keep the text is an open product decision.

## Proposal, not implemented: retrying a comment whose acknowledgement was lost

Today `POST /api/review/:token/comments` has no operation identity. If the
Worker stores a comment and the response is lost, the page lists the stored
comment (from the live frame) but the form still offers Retry, and Retry
stores a second identical comment. A minimal transport-retry contract, for
owner approval of the schema and the product behaviour:

- **One identity per intentional submission.** The form creates an
  `operationId` (a random UUID) when the reviewer submits, keeps it across
  Retry of *that* submission, and discards it once the comment is acknowledged,
  the text is cleared, or the target is explicitly changed. A new submission,
  even of identical text, gets a new id, so legitimate duplicates stay possible.
- **Request.** `commentSchema` gains optional `operationId` (UUID). Absent, the
  route behaves exactly as today, so older clients are unaffected.
- **Replay.** The Worker looks up `(link_id, operation_id)`. Found with the same
  author, body, parent, object/anchor and stop, it returns the stored comment
  (`{ id, pinNumber, threads, replayed: true }`, 200) without inserting or
  allocating a pin number. Found with a different payload, it answers 409.
  Not found, it inserts as today (201). Lease, revocation, expiry and the
  comment-access check run first, so a revoked link still gets 410 before any
  lookup.
- **Storage.** A new nullable column and a partial unique index, in a new
  migration:
  `ALTER TABLE review_comments ADD COLUMN operation_id TEXT;`
  `CREATE UNIQUE INDEX idx_review_comments_operation ON review_comments (link_id, operation_id) WHERE operation_id IS NOT NULL;`
  The insert would use the index (`INSERT … ON CONFLICT DO NOTHING`, then read
  back) so two concurrent retries cannot both insert. Existing rows stay NULL;
  a previous Worker ignores the column, so rollback is the previous build.
- **Out of scope for this proposal.** Offline queuing, replies and
  resolve/reopen (already idempotent), and how long ids are kept.

### Compatibility and outcomes, checked against the current route and schema

Checked read-only against `worker/routes/review.ts` (`commentSchema`, `POST
comments`, `threadsForLink`) and migrations `0007_review.sql` and
`0020_review_comment_stops.sql`. No open pull request adds a migration or
changes the review route, so the change would be `0021_review_comment_operations.sql`.

- **List ordering.** Both thread lists read `ORDER BY created_at` (per link and,
  for the owner, per scene). A replay inserts nothing and returns the stored row
  with its original `created_at` and `pin_number`, so ordering and pin numbers
  do not change. Pin numbers are still `MAX(pin_number) + 1` per link, computed
  before the insert; a replay or a conflicting insert discards the number it
  computed. (Two *different* comments posted at the same instant can already
  share a pin number today; that race is unchanged and separate.)
- **Older clients.** No `operationId`: the insert path is byte-for-byte today's,
  201, so a page opened before a deploy keeps working.
- **Older Workers.** `commentSchema` is `.strict()`, so a Worker without the
  field answers 400 to a page that sends it in the body. The page and the
  Worker ship as one Worker with `[assets]`, and `docs/deployment.md` orders a
  release as migrate, then deploy; a rollback restores Worker code only. So the
  mixed pairs are:

  | Page | Worker | Body field `operationId` | Header `Idempotency-Key` |
  | --- | --- | --- | --- |
  | old | new (migrated) | works, no replay (today's behaviour) | same |
  | new | new (migrated) | replay works | same |
  | new, left open | rolled back | **every comment 400** until reload | works, no replay (today's behaviour) |
  | any | new, migration not applied (wrong order) | 500 on the insert | 500 on the insert |

  The header column is the only transport that keeps every mixed pair working
  without a two-step release; the body field needs a first release that only
  tolerates the field, then the release that uses it. The last row is avoided
  by the documented order (migrate first) and is the same for both.
- **Concurrent retries.** The insert names the partial index's conflict target,
  `INSERT … ON CONFLICT (link_id, operation_id) WHERE operation_id IS NOT NULL
  DO NOTHING` (SQLite needs the `WHERE` to match a partial index; `INSERT OR
  IGNORE` would also hide foreign-key and NOT NULL errors). When nothing was
  inserted, it reads the winner back and answers as a replay.

| Request | Response |
| --- | --- |
| First attempt with a new `operationId` | 201 `{id, pinNumber, threads}`; broadcast as today |
| Unchanged retry (same id, same author, body, stop/object/anchor, parent) | 200 `{id, pinNumber, threads, replayed: true}`; no row, no new pin; threads broadcast again (as Reopen does) |
| Edited retry with the same id | 409 `{error, details: {id}}`, nothing stored; the stored comment stays listed. The shipped form avoids this by minting a new id when the text or target changes (below) |
| Two identical retries in flight | One 201 and one 200 `replayed`, in either order; one row |
| Retry after the link is revoked or expired | 410 from the review middleware before any lookup, even if the first attempt was stored; the page closes in place |
| A deliberately identical new comment | New submission, new id: 201 and a second row. The Worker never compares content across ids |

**After the link expires.** A retry gets 410 before any lookup and the open
page closes in place (the comment form unmounts with its text and Retry). A
fresh page load on the same link shows only "This review link can't be
opened", with no form, so no Retry is offered for a comment the reviewer
cannot confirm. Whether the earlier attempt was stored is then visible only to
the owner. Today's behaviour, verified in `review-stop-submit.spec.ts` and
`review-compare-submit.spec.ts`; the proposal does not change it.

**Tests to add once approved** (none ship before the migration is approved):

| Layer | Case |
| --- | --- |
| Worker | first attempt 201; unchanged retry 200 `replayed` with no new row or pin; edited retry 409; two concurrent identical retries give one row; identical text with a new id gives two rows; revoked/expired link 410 before lookup; request without an id unchanged; view link 403 |
| Worker | list order and pin numbers identical before and after a replay |
| Browser | lost acknowledgement then Retry stores one comment and the form clears; refused (503) then Retry still one comment; a second identical comment after success is a second thread |
| Rollout | page with the id against a Worker without it (per the chosen transport); Worker before migration refused by the deploy order check |

**Choices left to the owner before implementation:**

0. Transport: an `Idempotency-Key` request header (recommended: older Workers
   ignore it, so a rollback degrades to today's behaviour instead of refusing
   comments, and it ships in one release) or the `operationId` body field (needs
   a release that tolerates the field before one that sends it). The rest of
   the protocol is the same either way. **This is the choice that unblocks
   shipping under mixed clients and Workers.**
1. Approve migration `0021` (nullable `operation_id`, partial unique index on
   `(link_id, operation_id)`), with ids kept for the life of the comment row.
2. Edited retry: the form mints a new id when the text or target changes after
   a refusal (recommended: an edit is a new intention, and the 409 above stays a
   guard against client bugs), or it keeps the id and shows the 409.
3. Whether a replay re-broadcasts the threads (recommended, matching Reopen) or
   stays silent.
4. Whether replies (`parentId`) take part now or later. The same column and
   index cover them; only the reply form would need to send an id.
5. After a lost acknowledgement, once the live frame lists the stored comment:
   whether the form clears itself or keeps offering Retry (which would then
   replay harmlessly). This is the user-visible change and needs product sign-off.
