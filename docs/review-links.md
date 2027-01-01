# Review links (#19)

A review link opens one take (#10) of a scene without an account. The owner
picks the take. The Share sheet starts on the current take; a request without a
take uses the latest, and a scene with no take gets one saved by `createTake`
first. The link stores `take_id` and the take's name, and
reviewers are served from the take's snapshot in the `takes` table, so later edits
and later takes do not change what the link shows.

## Routes

Owner routes use the session cookie (deny-by-default, like every app route):

| Route | Purpose |
| --- | --- |
| `POST /api/scenes/:id/review-links` | `{access: view\|comment, takeId?, expiresInHours?, password?}` → `{link, token, path}`. `takeId` must be a take of this scene (404 otherwise). The token is returned once; only its SHA-256 is stored. An optional `Idempotency-Key` header names the request: the same key with the same body answers 200 with the link already made and its token, which is worked out from `SESSION_SECRET`, the account, the scene, the key and the body. If that link has ended, the answer is 409. |
| `GET /api/scenes/:id/review-links` | Links with visit count, last opened, state, latest decision, open comments. |
| `DELETE /api/review-links/:id` | Revoke; open reviewer sockets are closed (code 4403). |
| `GET /api/scenes/:id/viewpoints?takeId=` | `{viewpoints, cameras, revision}`: stored stops for the take (its own first, then scene-wide ones), the take's film-lens cameras as stops, and the revision of the list a `PUT` for the same `takeId` replaces. |
| `PUT /api/scenes/:id/viewpoints` | `{takeId?, revision, viewpoints}`: replaces the take's stops in order (no `takeId`: the scene-wide stops shown on every take). Answers 409 and changes nothing when `revision` is missing or is not that of the stored list. |
| `GET /api/scenes/:id/review` | Decisions and comment threads for the scene, with "out of date" flags. |
| `POST /api/scenes/:id/review/threads/:threadId/replies` | `{body}`: the owner answers a thread (#1090). Optional `Idempotency-Key`, as for reviewers. |
| `POST /api/scenes/:id/review/threads/:threadId/resolve`, `/reopen` | Same effect as the reviewer routes. |
| `POST /api/takes/:id/review/comments` | `{body, objectId, anchor}` or `{body, playback: {cueId, tick}}`: the owner comments on a saved take without a review link (#1091). |

An owner's reply is live on the link's open pages like any other. It carries
`byOwner: true` and the name "Owner"; the account's name and address are never
sent to a reviewer. A typed name never sets `byOwner`. The stored
`author_user_id` is not in any answer.

A comment made on a take belongs to no link, so its thread has `linkId: null`
and only the owner is shown it. Whether reviewers should see these comments is
an open owner decision. They are kept in `review_take_comments`, a table of
their own: `review_comments.link_id` is required, SQLite can only relax that by
rebuilding the table, and every reviewer read selects by `link_id`. Showing them
on links later is a change to `threadsForLink`, not to stored data.

`GET /api/scenes/:id/takes` and `GET /api/takes/:id` add `review` to a take that
has any: `latestDecision` (decision, name, time) and `openComments` (#1092). One
query reads them for the whole scene. A reviewer's decision never moves the
owner's Approved take.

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
| `GET /` | RL_REVIEW | `{link, scene, viewpoints, ar}`: [what a reviewer needs of the take](#what-a-reviewer-receives), its stops (stored, then cameras), and `ar` (object id → USDZ key); counts a visit, sets last opened. |
| `GET comments` | RL_REVIEW | Threads (with `outOfDate`) and decisions. |
| `GET assets/<key>` | RL_REVIEW_ASSETS | Only R2 keys referenced by the take's objects (and their USDZ variants), under the owner's prefix. `Cache-Control: private, no-cache` with an `ETag`: a browser may keep the file but asks before each reuse, and the link is checked before any answer. On a live link a matching `If-None-Match` gets 304 with no body; after revocation or expiry the same request gets 410, so a reviewer's warm cache, a new profile and another signed-in account all lose the model (#480). |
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

## Sharing the scene as it is now (#10, #19)

In Studio the Share sheet compares the open scene with its takes
(`client/src/components/takes/working-take.ts`, the same rules as the Export
sheet). When the scene has changed since the current take, and the chosen take
does not hold it either, the Take list also has **The scene as it is now · saves
Take N**. The button then reads **Save Take N and create its link**: it saves
the take first and links to that take. When the chosen take leaves out newer
work, the sheet says "Your newer changes are not in this link."

- Off, with the reason, while an edit is being saved, not saved, refused or
  waiting for a choice, or while the connection is lost. Saved takes can still
  be shared.
- Not offered for a Field comment, which needs an object in a saved take, or on
  the project page, which has no open scene.
- If the take is saved and the link fails, the sheet stays on that take, and
  Retry links to it.
- After a lost answer, trying again finds the take that was saved, and sends the
  same `Idempotency-Key`, so there is no second take and no second link, also
  when a try in between was refused or another link was revoked. If the lost
  link itself has ended, a new one is made. Other settings, a password included,
  make another link, and changing them after a failure turns Retry back into the
  button for that link. The key is kept in the page's memory; after a reload a
  lost link stays in the Links list, where it can be revoked.
- If the sheet is closed while the take is being saved, the take stays and no
  link is made.

**Export files instead** closes the sheet and opens Export on the same take, or
on the live scene. **Share a link instead** in Export does the reverse. Closing
the second sheet returns focus to the control that opened the first.

## What the reviewer is told

- **After an answer** the page names who answered and says the answer is for that
  take only. A request for changes also shows the words that were sent.
- **Changing an answer.** Every decision is stored and the newest counts. The person
  whose name is on the newest answer gets **Change my answer**; anyone else on the
  link still gets both choices.
- **Notes.** Only a request for changes carries a note. Cancel clears the typed
  words, and the page sends no note with an approval.
- **End date.** `link.expiresAt` is shown as "This link works until 1 Jan", with the
  year when it is another year and the time when it is today. A link without an end
  date says nothing.
- **Ended link.** A revoked or expired link says that comments and answers already
  given are kept. A link that was not found does not.

## Playing the visit

When the link's take has a score with at least one cue that plays, **Play the visit as
captions** sits under the journey stops (open on a wide screen, folded on a phone or in a low window). It is
the player from [playback.md](playback.md#playing-a-visit-in-guided-543-137), on the
frozen snapshot the link already sent: it makes no request and saves nothing. The page
says that the light and sound do not change on it.

- **What is shown:** each cue's label, its stop, what was written for that stop
  (`intent` and `viewpoint`), and the names of the objects it changes. A view-only link
  shows the same. Cues that do not play are listed with the reason. A cue without a name
  shows only its place among the cues that play, and "One cue" in that list.
- **Older links show less.** Pages before this one showed clients no stop notes, and cue
  names only in the cue comment form. `review_links.full_captions` (migration 0099) is 1 on
  links made since, and 0 on every link from before or from an earlier Worker. For a 0 the
  server leaves out the route's `beats`, which hold the notes, and the cue names that page
  did not show: all of them on a view link, those after the end of the score on a comment
  link. The visit still plays and follows its stops. Only a new link shows the notes; an
  old one is never changed.
- **The Share sheet** says "Clients will see the notes written for the stops in this take"
  when the chosen take's visit shows some. While it reads the take, or if it cannot, it says
  that clients will see any it has.
- **The view follows.** Reaching a cue that belongs to a stop selects that stop.
  Choosing a stop or viewpoint, by click or key, pauses the visit; Play goes on from the
  same place and returns to its stop.
- **It pauses** when it is folded or under the phone's comments. While two takes are
  compared it is put away, paused. It keeps its place each time.
- **Keys:** `[` and `]` go to the previous and next cue. No other review key uses them.

## Passwords

The password is checked once, by `unlock`, with bcrypt (cost 10, roughly
60–100 ms CPU) on the strict limiter. Success returns an HMAC grant signed with
`SESSION_SECRET`, naming the link and a 12-hour expiry. Later requests send it as
`X-Review-Grant`, or `?grant=` where a header cannot be set (asset URLs, the
WebSocket). No other anonymous request runs bcrypt. A grant for one link does
not open another.

Rotating `SESSION_SECRET` does not lock out a reviewer who already unlocked a
link, as long as the old value is kept as `SESSION_SECRET_PREVIOUS` for the
window described in [deployment.md](deployment.md#rotating-session_secret).

## What a reviewer receives

`GET /` does not send the stored take. `reviewScene` (`shared/review-scene.ts`)
writes out, field by field, what the review page and its headset view use; the
same goes for every link, view-only or comment, whenever it was made. The stored
take, the owner's own views and exports are not changed.

| Part of the take | Sent |
| --- | --- |
| Scene | id, revision, discipline, bounds. The title is on `link`; `title` and `projectId` are blank. |
| Objects | id, parent, name, group, kind, position, size, rotation, asset, visibility, status, provenance, and only the params the kind is drawn from (`REVIEW_PARAMS`). An opening always says whether it is a door or a window. Role, notes and the lock are blank. |
| Materials | the colours in use, under made-up ids. No material name. |
| Blockout | centre line, setting line, north. |
| Native parts | geometry, placing and colours. No names. |
| Experience plan | venue, rooms (name and outline), routes, stops and what was written for each stop. No room notes, points of interest, equipment, sequence or assumed speed. |
| Playback score | frame rate, length, and cues with their names and times. No tracks, levels, loop or what a cue changes. |
| Sound | where each sound plays, its name, loudness and distance, and which file version it uses. Not the file's name or its rights; the audio only while that version is released. |
| Any other setting | nothing |

A new setting or field is therefore not sent until it is added there, with its
line in `worker/test/review-private.test.ts`. A new kind of object needs an entry
in `REVIEW_PARAMS`, empty if it is drawn from its size alone, and a new native
shape one in `REVIEW_SHAPES`.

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
An old pinned link does not publish future takes automatically. Comparison
uses the revised link's existing permissions and retains its grant in memory.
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

### Cue comments (#138)

On a comment-enabled link with a saved score, **Comment on a cue** pins a
thread at the cue's authored time, or the earliest eligible time for a
zone-entry trigger. A cue can carry a journey stop or stand on its own.
The request sends `playback: { cueId, tick }`. The Worker verifies both
against the link's saved score and records that take's ID, scene revision,
and frame rate, along with the cue's journey stop when it exists in that
take. Replies use the parent thread's context.

On an unconfirmed submission, the form keeps the text and retries the
same draft with the same `Idempotency-Key`. The server returns the stored
thread for an identical retry. Changing the cue or tick under an already
used key returns 409.

The source comment always displays its recorded time and rate. An authorized
comparison shows the same tick at the revised score's rate when that score
covers the instant. It labels a missing cue or unavailable instant and
keeps both takes' decisions separate.

Apply migration `0035_review_comment_playback.sql` before deploying the
Worker. Existing comments have a null playback anchor. The previous Worker
can still read the thread text and any journey stop after the migration.

## Stops

Stops belong to a take (`review_viewpoints.take_id`) or, with a NULL take, to
every take. Film-lens cameras (#15) in the take are added after the stored stops
at read time: the camera's position, looking down its axis to its focus
distance, with its vertical field of view, named "<camera>, <focal length> mm".
Studio edits stops with `ViewpointEditor`
(`client/src/components/review/viewpoint-editor.tsx`).

A walk in Guided can stand at the usual start, in the middle of each room, or at
each scene-wide stop, standing or seated with the eyes at 1.20 m. The
walk looks level and stands on the nearest floor, and says when that is
not where the view was saved. "Save this view for reviewers"
(`client/src/components/studio/scene-walk.tsx`) adds one scene-wide stop through
the same `PUT`. Scene-wide stops are read when a link is opened, so links already
sent, and links to older takes, show it too; the form says so before saving. The
`PUT` replaces the whole list, so it must name the `revision` that came with the
list it was made from: a SHA-256 of that list's stops and their order, computed
when it is read and not stored. An outdated save is refused, also when the other
save lands at the same moment. The walk then keeps the name and offers to save
again. `ViewpointEditor` keeps what was typed, names the stops that are stored
now, and lets the owner load those or replace them.

## Presence

The owner's open Studio is told as well (#1094): `{type: "review", change}` after
each comment, resolve, reopen or decision, and `{type: "review-presence",
reviewers}` when a reviewer joins, leaves or changes their name. Studio then reads
its own lists again. These, job progress and proposals go to owner sockets only;
a reviewer's socket gets only its own link's comments, decisions and presence.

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
empty form. The owner chose to keep this behaviour (2026-12-10, #138).

## Retrying a comment whose acknowledgement was lost (#138)

If the Worker stores a comment and the response is lost, the page lists the
stored comment (from the live frame) and the form still offers Retry. Retry
must not store a second copy. The owner chose this contract on 2026-12-10
(recorded on #138); it covers new comments and replies.

- **One key per intentional submission.** The form mints a random UUID when
  the reviewer submits and sends it as the `Idempotency-Key` request header
  (`client/src/components/review/submission-key.ts`). A Retry of the same text
  to the same target, under the same name, reuses it. Editing the text,
  explicitly retargeting the unsent comment to another stop, changing
  "Your name", or picking a new spot for an unsent pin is a new submission
  with a new key. The key covers everything the Worker compares on a replay,
  so the shipped page never sends the 409 case below. Renaming after a lost
  acknowledgement therefore posts a second comment under the new name (the
  first is already listed under the old one), rather than refusing every Retry.
  The key is released once the comment is acknowledged or the text is
  cleared, so a deliberate repeat of the same words is a second comment.
- **After a lost acknowledgement** the form keeps its text and Retry. Retry
  replays harmlessly (200) and clears the form, as a first success does.
- **Header, optional.** `[A-Za-z0-9_-]{8,100}`; any other value is 400 and
  nothing is stored. Without the header the route is today's, 201.
- **Order of checks.** The review middleware's link, lease, revocation and
  expiry checks (410) and the comment-access check (403) run before the key is
  looked up, so a revoked link refuses a retry even if the first attempt was
  stored.
- **Replay.** A stored comment with the same `(link_id, operation_id)` and the
  same author, body, parent, object, anchor and stop is answered with
  `{ id, pinNumber, threads, replayed: true }` (200). Nothing is inserted and
  no pin number is allocated. The threads are broadcast again, as Reopen does,
  so a viewer that missed the first frame converges.
- **Different content under one key** answers 409 `{ error, details: { id } }`
  and stores nothing. The shipped form never sends this (it mints a new key on
  an edit); the 409 guards against client bugs.
- **Storage.** Migration `0021_review_comment_operations.sql`:
  `ALTER TABLE review_comments ADD COLUMN operation_id TEXT;`
  `CREATE UNIQUE INDEX idx_review_comments_operation ON review_comments (link_id, operation_id) WHERE operation_id IS NOT NULL;`
  Keys are kept for the life of the comment row; existing rows stay NULL.
- **Concurrent retries.** A keyed insert names the partial index,
  `INSERT … ON CONFLICT (link_id, operation_id) WHERE operation_id IS NOT NULL
  DO NOTHING` (SQLite needs the `WHERE` to match a partial index; `INSERT OR
  IGNORE` would also hide foreign-key and NOT NULL errors). When nothing was
  inserted, the Worker reads the winner back and answers as a replay.
- **Out of scope.** Offline queuing; resolve and reopen (already idempotent);
  decisions.

| Request | Response |
| --- | --- |
| First attempt with a new key | 201 `{id, pinNumber, threads}`; broadcast as before |
| Unchanged retry (same key, author, body, stop/object/anchor, parent) | 200 `{id, pinNumber, threads, replayed: true}`; no row, no new pin; threads broadcast again |
| Same key, different content | 409 `{error, details: {id}}`, nothing stored; the stored comment stays listed |
| Two identical retries in flight | One 201 and one 200 `replayed`, in either order; one row |
| Retry after the link is revoked or expired | 410 from the review middleware before any lookup; the page closes in place |
| View-only link | 403 before any lookup |
| A deliberately identical new comment | New submission, new key: 201 and a second row. The Worker never compares content across keys |
| No header (a page opened before the release) | Today's insert, 201 |
| Malformed header | 400, nothing stored |

**Ordering.** Both thread lists read `ORDER BY created_at`. A replay returns
the stored row with its original `created_at` and `pin_number`, so ordering
and pin numbers do not change. Pin numbers are still `MAX(pin_number) + 1` per
link, computed before the insert; a conflicting insert discards the number it
computed. (Two *different* comments posted at the same instant can already
share a pin number; that race is unchanged and separate.)

**Rollout.** The page and the Worker ship as one Worker with `[assets]`, and
`docs/deployment.md` orders a release as migrate, then deploy; a rollback
restores Worker code only.

| Page | Worker | Result |
| --- | --- | --- |
| old (no header) | new, migrated | today's behaviour, 201 |
| new | new, migrated | replay works |
| new, left open | rolled back to a Worker without this change | the header is ignored: today's behaviour, no replay |
| new | new, migration **not** applied (wrong order) | keyed comments fail with 500; requests without the header still work. Avoided by migrating first |

Rolling the Worker back leaves the column and index in place; an older Worker
neither reads nor writes them, and its inserts leave `operation_id` NULL.

**After the link expires.** A retry gets 410 before any lookup and the open
page closes in place (the comment form unmounts with its text and Retry). A
fresh page load on the same link shows only "This review link can't be
opened", with no form, so no Retry is offered for a comment the reviewer
cannot confirm. Whether the earlier attempt was stored is then visible only to
the owner (`review-stop-submit.spec.ts`, `review-compare-submit.spec.ts`).

**Tests.**

| Layer | File | Cases |
| --- | --- | --- |
| Worker | `worker/test/review-comment-operations.test.ts` | no key unchanged; unchanged retry 200 `replayed` with no new row or pin, then a new key gets the next pin; edited body, author, object, anchor or parent under one key 409; reply replay; keys scoped per link; two concurrent identical retries one row; a repeat that loses the insert race replays the winner; malformed key 400; view link 403 and revoked link 410 before lookup; replay broadcasts the threads again |
| Client | `client/src/components/review/stop-comment.test.tsx` | one key across Retry; new key on an edit, an explicit retarget, after an acknowledgement, and after clearing the text |
| Browser | `tests/e2e/review-comment-retry.spec.ts` | lost acknowledgement then Retry stores one comment, sends the same key and clears the form; refused (503) then Retry one comment, then the same words again are a second thread with a new key; a reply retried after a lost acknowledgement is stored once |

Browser Back with an unsent comment is unchanged (discarded, no prompt), as
the owner chose on 2026-12-10.
