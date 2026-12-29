# Free scene creation

`POST /api/scenes/create` accepts `shared/scene-creation.ts`: a UUID requestId,
explicit new or existing project, scene title, discipline and metre bounds.
Normal authentication, ownership and rate limits apply. This operation has no
credit, model, provider, R2 or queue path.

The owner/requestId receipt reserves immutable project, scene and take IDs.
A changed body with the same key refuses with 409. A D1 batch commits a new
project (when requested), scene, first take and completed receipt together.
An interrupted batch leaves no partial workspace; retrying resumes its receipt.
Concurrent or lost-response retries return the same scene, including subsequent
edits. Receipt completion is checked inside every insert, so replay never
resurrects a deleted scene. Receipts survive project deletion and cascade only
when their owner is deleted. No cleanup job should discard these replay keys
without defining a bounded client replay window first.

The New scene sheet stores an unacknowledged body in sessionStorage under the
signed-in user's ID before dispatch. Reopening offers recovery of that original
request. Acknowledgement clears it and invalidates project/scene queries.
`GET /api/scene-creations/:requestId` (#543) reads the caller's own receipt and
writes nothing: `saved` with the scene's id, project and current title,
`deleted` when that scene has been removed since, or 404 when no creation with
that id has committed (including another account's id and an interrupted batch).
The 404 names the caller's own account; the page takes it for an answer only when
that is the account it shows.
After a reload, Scenes, Projects and the New scene sheet ask it about a stored
request. A saved answer clears the request and offers the scene; 404 or no
answer keeps it as not confirmed. A matching title is never used as evidence.
Replies can arrive out of order: an answer clears only the request it is for.
Leaving a request behind while the server cannot be asked says that its outcome
is still unknown.

The reply to a creation decides what happens to the stored request: 401 and 429
are answered before the request is read and can pass later, so it is kept; any
other 4xx except 408 and 425 cannot pass, so it is no longer pending, after the
lookup above when an earlier attempt is still unknown or the answer is 409; 5xx
or no reply stays not confirmed. A refused request moves to a list of its own in
sessionStorage with the reason, whether its sheet is open or closed. The form
keeps the choices, and after the sheet closes Scenes and Projects say why nothing
was created and can fill the form again. Only Continue scene does that: a sheet
opened any other way keeps the project and start it was opened with. It leaves the list only when its choices
are sent again or it is dismissed; another scene never takes its place.

`brief` (#362) is optional: the text the scene was started from, at most 20,000
characters, kept whole. The New scene sheet sends it with Create empty scene. It
lives in the owner's creation receipt and nowhere else, so there is no migration,
and the scene, its takes, review links and exports do not carry it.
`GET /api/scenes/:id/brief` answers `{ brief }` to the scene's owner only: the
receipt's text, or the brief of the breakdown the scene was confirmed from, or
null. Studio shows it behind Brief in the top bar, and below 900 px behind Scene
brief in More. It asks for the text only when the person opens it: `GET
/api/scenes/:id` says there is one with the header `X-Scene-Has-Brief: 1`, never
in the scene itself. The receipt gets the text in the batch that completes the
creation, so one that never completes keeps none of it. A deleted scene hides its
brief at once and gives it back if the scene is restored; the final deletion,
after 30 days, removes the scene and the receipt's text together. The receipt
itself stays, so a replay is still refused, as a deleted scene and not as a
changed request. A breakdown is not part of its scene: it keeps its own brief
until its project is deleted.

`assumedBounds` is optional: the axes (`width`, `depth`, `height`, each once) of
`bounds` that nobody gave. It is kept in the receipt like the rest of the request,
so a retry must send the same list. The page does not send it yet, and the scene
gets no mark from it yet (`docs/scene-foundation.md`, Assumed sizes).

The sheet proposes a scene name the destination does not already hold (#353).
It waits for the scene list to do so unless a name is typed, and says when the
list could not be read.

### The free sample

The sheet offers one sample, **Harbour light exhibition** (`harbour-light`, #362,
#353), built by `shared/harbour-light.ts`: Arrival, Archive and Reveal, Opening A
(1.80 m) and Opening B (2.00 m) between them, one visitor route, one stop per room
and three silent light cues. It is stored as ordinary objects, an experience plan
and a playback score, so Plan, Rehearse, Takes, Export and Review read it like any
other scene. It needs a scene of at least 18 × 8 × 3 m and is refused with those
sizes in a smaller one, before anything is written.

Its content has a version, `HARBOUR_LIGHT_VERSION`, which the first-time designer
study records. Change any value and give it a new version.

The earlier sample, `three-room`, is no longer offered but is still accepted, so a
request sent or stored before the change completes as it was asked. Scenes made
from it are not touched. The three-room *recipe* for briefs is a separate thing
and stays (`docs/free-breakdown-authoring.md`).

A route's clearance counts a door in a wall as a way through, in every scene: it
is measured to the jambs. The door's **Parent** in the Inspector must be that
wall; a door drawn in Studio starts without one. It must also stand on the wall's
foot, be at least 2 m high, lie inside the wall's length and height, sit on its
centre line at the same angle and be at least as thick. A window, or an opening
that misses any of these or is not exact, leaves the wall whole
(`shared/lens/experience/passages.ts`). It is a plan check, not an accessibility
or egress assessment.

Closing before the Create action does not send a write. Closing after dispatch
cannot revoke an already committed creation; its outcome is recovered instead.
Changing an explicit discipline applies to both new and existing projects.

Migration `0027_scene_creations.sql` is additive. Rollback application code can
leave this table in place. No production migration or deployment was performed.
Target preview/production checks remain with the owner; local browser evidence
is not deployment acceptance. #514's dashboard auto-project timing decision is
separate and unchanged.

D1 batch atomicity is documented by [Cloudflare](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch).

Recovery switches immediately to the authenticated account's own stored request,
including when identity becomes known after mount. Switching accounts closes an
open account-bound sheet; an old committed response cannot navigate the new
session or clear its pending request. Component regression tests exercise these
transitions without changing server ownership checks.
