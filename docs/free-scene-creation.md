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
