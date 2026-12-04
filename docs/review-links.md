# Review links (#19)

A review link opens one take of a scene without an account. Until takes (#10)
land, a link freezes the scene document at creation into `review_links.snapshot`
(take name "Revision N", `take_id` NULL); later edits do not change what the link
shows. When #10 lands, link creation should take a take id and read its snapshot.

## Routes

Owner routes use the session cookie (deny-by-default, like every app route):

| Route | Purpose |
| --- | --- |
| `POST /api/scenes/:id/review-links` | `{access: view\|comment, expiresInHours?, password?}` → `{link, token, path}`. The token is returned once; only its SHA-256 is stored. |
| `GET /api/scenes/:id/review-links` | Links with visit count, last opened, state, latest decision, open comments. |
| `DELETE /api/review-links/:id` | Revoke; open reviewer sockets are closed (code 4403). |
| `GET/PUT /api/scenes/:id/viewpoints` | Named stops (name, camera position and look-at target in metres, optional fov). PUT replaces the list in order. |
| `GET /api/scenes/:id/review` | Decisions and comment threads for the scene, with "out of date" flags. |
| `GET /api/review-status` | Dashboard values: latest decision per scene, and `needsYou.reviewLinksAwaitingDecision` / `unresolvedComments`. #13 reads these in place of null. |

Anonymous routes sit under `/api/review/:token/` and are authenticated by the
link-token row of the authenticator table in `worker/middleware/auth.ts`
(`worker/review/auth.ts`). Unknown tokens return 404; revoked and expired links
return 410; none returns scene data or assets.

| Route | Limiter | Purpose |
| --- | --- | --- |
| `POST unlock` | RL_REVIEW_STRICT | `{password}` → `{grant, expiresAt}` |
| `GET /` | RL_REVIEW | Take snapshot and viewpoints; counts a visit, sets last opened. |
| `GET comments` | RL_REVIEW | Threads (with `outOfDate`) and decisions. |
| `GET assets/<key>` | RL_REVIEW_ASSETS | Only R2 keys referenced by the take's objects, under the owner's prefix. `Cache-Control: private`. |
| `POST comments` | RL_REVIEW_STRICT | New pin `{authorName, body, objectId, anchor}` or reply `{authorName, body, parentId}`. Comment links only (403 on view links). |
| `POST comments/:id/resolve` | RL_REVIEW | Resolve a thread. Comment links only. |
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
or status differs between the link's take and the latest scene, or the object no
longer exists. When #10 lands, compare against the latest take instead.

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
registry); a thread list with reply and resolve; the decision bar on comment
links; objects with their exact / visual only tag and size. Below 768 px the
viewport is full screen, stops are a swipe row and comments open in a bottom
sheet. "View in your space" appears only when the take references a `.usdz`
asset (none do until the BIM pack in #20 writes one).

The share sheet (`client/src/components/review/share-sheet.tsx`) replaces the
project page's Share dialog and is registered as "Share for review" (mod+shift+S).

## Outstanding

- Takes (#10): links snapshot the scene instead of naming a take id.
- Studio entry point for the share sheet and a viewpoint editor (saving the
  current camera as a named stop) belong in `client/src/pages/studio.tsx`.
- World layer (#12): no world exists yet, so no phone point budget is applied.
- Claude Design prompt 13 artboards have not been produced.
- Whether comment links should require an email check is still open; today a
  typed name is enough, behind the strict limiter.
