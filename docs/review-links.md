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
| `GET live` | RL_REVIEW | Reviewer WebSocket (`?name=`, `?grant=`). |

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

S08's #138 stop/revision extension can join on the same stable thread and opaque
stop IDs; these operations update only `resolved_at`. This contract does not
implement new stop columns, walkthrough controls or revision comparison UI.

`tests/e2e/review-reopen.spec.ts` exercises the actual local D1/DO path in two
anonymous browser contexts: keyboard resolve–reopen–resolve, live frames and
second-viewer UI without extra comment reads/navigation, stable thread/reply
identity and timestamps, view-only refusal, and persistence after reload. A
390 px desktop Chromium emulation case injects one explicit synthetic 503 before
retrying the real endpoint, verifying the failed attempt leaves data resolved
and the named Retry is keyboard-operable. This is not physical-phone or spoken
assistive-technology evidence.
