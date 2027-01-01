# Super admin access, telemetry and the operations overview

Issues #126 (grant), #127 (telemetry) and #128 (overview API). The console that
reads this API is #129.

## Model

A super admin is not a kind of account. It is a property of one **session**,
checked again on every request. A request to `/api/admin/*` is allowed only
when all of these hold:

1. The session cookie resolves to a user (`requireAuth`; otherwise 401).
2. That user has an **active grant** in `admin_grants` (not revoked).
3. The session was **authenticated by Google** (`sessions.auth_method = 'google'`).
4. The Google subject recorded on the session equals the subject the grant is
   bound to (`admin_grants.google_sub`).
5. The user's current Google identity (`users.google_id`) is still that subject.

Anything else gets `403 {"error":"Super admin access required"}`.

Why the session and not the account: Google sign-in links to an existing
account by verified address, so an account first registered with a password
can later gain a Google identity while the password keeps working. A role on
the account would then be reachable with the password. Here the same account
signed in with its password, or through X, is an ordinary user.

Linking by verified address happens only while the account has **no** Google
identity (`users.google_id IS NULL`, checked inside the UPDATE). If the
account is already bound to a different Google subject, the sign-in is
refused as a failed Google sign-in and the stored identity is left as it is;
an address that changes hands at Google cannot take over the account or the
grant bound to its identity.

Consequences worth knowing:

- Sessions created before migration `0013_admin.sql` have no recorded method
  and can never be admin sessions. Sign in again with Google.
- Revocation takes effect on the next request of a session that is already
  open; there is nothing to expire or flush.
- MCP bearer tokens and review-link tokens cannot reach `/api/admin/*`. Their
  authenticators run only on `/api/mcp` and `/api/review/`, and the admin check
  additionally requires the session-only marker those credentials never set.
  A request that carries any `Authorization` header is refused (403) even
  with a valid admin cookie.
- Authentication is chosen from the same canonical, percent-decoded path Hono
  routes on (`c.req.path`), so `/api/%61dmin/...` is the admin path to the
  authenticator as well as to the router.
- `GET /api/auth/user` returns `isSuperAdmin`, true only for a session that
  passes the check above, and false for any request carrying an
  `Authorization` header (the gate refuses that request, so the flag does
  too). It is a display hint for the client; the server never trusts it.

The gate is mounted once in `worker/index.ts`
(`app.use("/api/admin/*", requireSuperAdmin)`, directly after `requireAuth`),
so a route added under that prefix is refused by default.

### Cross-site request forgery

The session cookie travels with requests a browser makes on an admin's
behalf, so every `/api/admin/*` request other than `GET` and `HEAD` must also:

- carry an `Origin` header equal to the request's own origin (scheme, host
  and port), otherwise `403 {"error":"Cross-origin request refused"}`; a
  missing `Origin` is refused the same way;
- declare `Content-Type: application/json` (parameters such as `charset` are
  allowed), otherwise `415`.

This guard (`requireSameOriginJson`) runs before the super admin check, so a
forged request never reaches the grant code and leaves no audit row.

### Privileged identities are not exposed

Any account that has ever held a grant (active or revoked) is a privileged
identity. Its address, first and last name and avatar are replaced by `null`
in every account and MCP context: `GET /api/auth/user`, the password login
response, and the `user` the session and MCP bearer authenticators put on the
request. This holds for every credential of the account (Google, password, X,
MCP token), not only an admin session. Code that reads `c.get("user")` for
such an account therefore sees no address: billing receives `email: null` for
it, and Stripe checkout is started without a prefilled `customer_email`
(`worker/services/stripe.ts` sends one only when an address is present), so
the operator types an address into Stripe's own form. Take author metadata (`GET
/api/scenes/:id/takes`, `GET /api/takes/:id`) shows the neutral label
`Operator` instead of the name or address. Ordinary accounts are unchanged.

## Bootstrap: the first operator

No grant exists on a new deployment, and only an admin can grant. The first
grant is created by the Google callback, once, when **all** of these are true:

- the Worker secret `SUPER_ADMIN_BOOTSTRAP_SHA256` is set to 64 hex characters;
- Google reports the signing-in address as verified (`email_verified`);
- the SHA-256 of that address (trimmed, lowercased) equals the secret, compared
  in constant time;
- `admin_grants` has never held a row, active or revoked. The insert is
  conditional on that, and a database trigger (`admin_grants_bootstrap_once`)
  refuses any grant without an issuer once any row exists, so neither a code
  path nor a hand-written statement can bootstrap twice.

Google's userinfo answer is validated, not cast: `sub` must be 1 to 255
printable ASCII characters, or the sign-in fails. `email_verified` counts only
when it is the boolean `true`; a string `"true"` neither bootstraps nor links
an existing account by address.

The grant is bound to that user id and Google subject and audited as
`admin.bootstrap`. Password registration, password login and X sign-in never
run this check. The address itself is never stored, logged or returned, and it
must not be written into the repository, an issue, a commit message or a test.

### Procedure

Do this privately, after the Worker and migration `0013` are deployed and the
checks under "Verify" below pass for an ordinary account.

1. Compute the hash locally. This reads the address without echoing it or
   leaving it in shell history:

   ```sh
   read -rs ADDRESS && ADDRESS="$ADDRESS" node -e 'const c=require("node:crypto");process.stdout.write(c.createHash("sha256").update(process.env.ADDRESS.trim().toLowerCase()).digest("hex")+"\n")'; unset ADDRESS
   ```

   This applies the same normalisation as the Worker (`trim()` then
   `toLowerCase()`), so the hash matches for any address, including non-ASCII
   ones. A `tr`-based pipeline can differ from it for non-ASCII characters.

2. Store the 64-character result as a secret, never as a `[vars]` entry (the
   deployment preflight rejects it there):

   ```sh
   npx wrangler secret put SUPER_ADMIN_BOOTSTRAP_SHA256 --env <environment>
   ```

3. The operator signs in **with Google** using that address. The grant is
   created during that sign-in.
4. Verify (next section), then delete the secret. It has no further effect
   once any grant exists, and removing it leaves nothing to guess at:

   ```sh
   npx wrangler secret delete SUPER_ADMIN_BOOTSTRAP_SHA256 --env <environment>
   ```

The hash of an address is guessable by anyone who can guess the address, so
treat the secret as you would the address: it exists only in secret storage,
and only until step 4.

### Verify with independent sessions

Use three separate browser profiles (or private windows):

| Session | Expected |
| --- | --- |
| The operator, signed in with Google | `GET /api/admin/overview` is 200; `/api/auth/user` has `"isSuperAdmin": true` |
| The same account, signed in with its password (if it has one) | 403; `"isSuperAdmin": false` |
| Any other account | 403 |
| No session | 401 |

Then check the audit trail (`GET /api/admin/audit`) shows exactly one
`admin.bootstrap` row and one `admin.denied` row for each refused account.

## Granting and revoking

- `POST /api/admin/grants` `{"userId","reason"}` grants an existing user. The
  user must already have a linked Google identity (400 otherwise), because the
  grant binds to it. A second active grant for the same user is 409.
- `POST /api/admin/grants/:userId/revoke` `{"reason"}` revokes. A revocation
  that would leave no other **usable** grant is refused (409). A usable grant
  is active and bound to the Google subject its user still holds
  (`users.google_id = admin_grants.google_sub`); an active grant whose user
  has since changed Google identity cannot open an admin session and does not
  count. The check is part of the UPDATE, so two admins revoking each other at
  once cannot leave none, and a database trigger enforces the same rule for
  any writer.
- Revoking also ends the rest of that person's access, in the same database
  transaction: every session on every device, every connector and API token
  with its refresh tokens, and any app connection still being authorized.
  Their account, projects and review links stay, and they can sign in again as
  an ordinary user. A refused revocation ends nothing. Revoking yourself signs
  you out too.
- The actor's own authority is checked again **inside** each grant and revoke
  statement: the actor must still hold a usable grant bound to the Google
  subject their session was authenticated as. An actor revoked after
  `requireSuperAdmin` let their request in, but before the write, is refused
  with 403 and the attempt is audited as `refused`; nothing changes. The
  actor's authority is decided before anything about the target, so such a
  request gets 403 also when the target does not exist, has no Google
  identity, already holds a grant or holds none to revoke (instead of the
  400, 409 or 404 an authorized actor would get).
- `reason` is required, trimmed, 1 to 500 characters, and must not carry a
  private shape (see "Private shapes in free text" below). Such a reason is
  refused with 400 and nothing is written. Refer to people by user id and to
  jobs and exports by id. An `@` not followed by a domain (`@oncall`) and
  plain prose are ordinary text.
- `GET /api/admin/grants` lists every grant, active and revoked, by user id.

If a granted user's Google identity changes, their grant stops matching.
Revoke it and grant again.

### Plans given by an operator

See [plans.md](plans.md#plans-given-by-an-operator-1280). The user id is as in the audit trail.

- `GET /api/admin/users/{id}/plan` shows the plan, where it comes from, its limits, the use,
  and the last 50 overrides. No name or address.
- `POST /api/admin/users/{id}/plan-overrides` `{"plan","days","reason"}` or
  `{"entitlement","value","days","reason"}` gives one. Refused (503) until a rule is approved.
- `POST /api/admin/users/{id}/plan-overrides/{overrideId}/remove` `{"reason"}` ends it now.

### Credits left reserved

When a request stops between reserving credits and settling them, or the image
service fails without an answer, nobody here
knows whether the provider ran, so the credits stay reserved (#547).

- `GET /api/admin/credits/held` lists those older than 15 minutes, oldest first, 50 at a
  time. `count` is the number of all of them; `nextCursor` is the `?cursor=` of the next page,
  or null.
- `reference` is the server's own name for a request, also in the audit target. `jobId` can be
  chosen by the person's page, and the console hides one that is shaped like a secret.
- `provider`, `providerJobId`, `startedAt` (accepted by the provider), `status` and `endedAt`
  come from the job's row, and are null where it has none. For an image the app knows no
  request id: use the provider and the time.
- `waits` is null when an admin can settle it. Otherwise it still ends by itself: `reason` is
  `ending`, `placing`, `used-elsewhere`, `scene-deleted` or `unanswered`, and `until` is when an
  admin can settle it if it is still held, or null while that is not known.
- `notPlaced` marks a result that was made
  and stored but could not be put in the scene; `returnsAt` is when its credits go
  back by themselves, and `returnPaused` says that its scene is in Recently deleted,
  where that time does not count.
- `POST /api/admin/credits/adjust` `{"userId","credits","operationId","reason"}` adds whole
  credits or takes unused ones back. Refused (503) until the owner approves the most one
  adjustment can move. Never your own account. The same operation id is one adjustment.
- `GET /api/admin/credits/reconciliation` lists differences between the credit ledger, the
  balances, the reservations and the jobs. It changes nothing ([credit-lifecycle.md](credit-lifecycle.md#the-ledger)).
- `GET /api/admin/credits/stripe-comparison?days=2` compares the ledger with Stripe. It changes nothing.
- `POST /api/admin/credits/settle` `{"userId","jobId","outcome","evidence"}`
  settles one. First find the request in the provider's own records. 409 with
  `details.reason` while it still ends by itself.

| `outcome`: what the provider's records show | Charged to the person | Counts towards the spend ceiling |
| --- | --- | --- |
| `not-run`: it never ran | no | no |
| `made-not-delivered`: it ran, and the person did not get the result | no | yes |
| `delivered`: it ran, and the person has the result | the full price | yes |

If the records do not answer, settle nothing: there is no outcome for that, and
nothing releases the credits on its own, except those of a `notPlaced` result, after
[7 days of failed tries](credit-lifecycle.md#results-that-cannot-be-put-in-the-scene). `evidence` says what was checked and
where, under the same rules as a grant `reason`. It is saved in the audit trail
as `admin.settle-credits`, in the same transaction as the settlement. A
settlement cannot be changed afterwards. An admin cannot settle their own
credits, and only images and Studio jobs, which have one fixed price each, can be
settled here. A Studio job that is still queued or running is not listed.
[credit-lifecycle.md](credit-lifecycle.md) says which endings leave credits reserved.

The console shows this under **Held credits**. It asks what the records show,
says what that does to the person's balance, and asks once more before sending.
Whether every admin may settle, and whether a second person must agree, is the
owner's decision: [settlement-approval.md](settlement-approval.md).

### Ending a person's access

`POST /api/admin/users/:userId/end-access` `{"reason"}` signs a person out
everywhere and disconnects their apps, from their next request. It is one
transaction with its `admin.end-access` audit row, so neither happens alone.

- **It reaches a request already under way.** An admin change, a new connection
  or a new review link that was let in just before is refused when it is written.
  Other requests already running can still finish once: saving a scene, project,
  task or take, uploads, exports and starting paid work. The next one is refused.
- **It is not a ban.** The account and its projects stay, and the person can
  sign in again. Blocking sign-in is not built; see
  [Ended, suspended, deleted](#ended-suspended-deleted).
- **It does not remove admin access.** Revoke the grant as well.
- **An open scene** is closed before it can take another edit or be told about
  another change. An idle one stays open, but nothing is sent through it. This
  holds for every way a session ends: here, revoking a grant, a password reset,
  signing out and expiry.
- **A request already running** when access ends can still finish. A new API
  token or connection cannot be created that way.

### Ended, suspended, deleted

| | What it means | State |
| --- | --- | --- |
| Access ended | Every session, connector and API token stops. The account, projects and review links stay, and the person can sign in again. | Built: end access, revoke a grant (both also remove connections being set up), password reset |
| Account suspended | The person cannot sign in until someone lifts it. Data stays. | **Not built.** Needs an owner decision: who may suspend, for what, and how it is appealed |
| Account deleted | The account and its data are removed for good. | **Not built.** Needs a decision on how long records and backups are kept |

Do not tell someone their account is suspended or deleted when only their
access was ended.

### Private shapes in free text

Grant and revoke reasons are the only free text the admin API writes, and they
land in an append-only trail. One detector, `shared/admin.ts`
(`findPrivateShape`, `redactPrivate`), defines what they must not contain. It
is applied twice:

1. **At input.** `POST /api/admin/grants`, `POST
   /api/admin/grants/:userId/revoke` and `POST /api/admin/credits/settle` answer 400 with a message naming the
   shape, and write no grant and no audit row.
2. **On readback.** `GET /api/admin/audit` (`reason` and `target`) and every
   grant in `GET /api/admin/grants` and the grant/revoke responses (`reason`)
   replace each matching span with `[redacted]`. This covers rows written
   before the input check existed and rows written by hand (the manual
   recovery SQL). The console also passes all server text through the same
   detector before showing it.

| Shape | Matches | Example (synthetic) |
| --- | --- | --- |
| email | an `@` followed by a dot-separated domain, with or without a local part or spaces | `ops@example.test`, `lead @ example.test` |
| object key | a known R2 prefix (`users`, `exports`, `scenes`, `projects`, `layouts`, `models`, `worlds`, `lods`, `takes`, `thumbnails`, `uploads`, `assets`, `cut-lists`) followed by a path that ends in a file extension or has a segment carrying a digit (version segments such as `v2` do not count); or any path of two or more segments ending in a file extension with a segment that carries a digit | `users/<id>/models/job-1.glb`, `users/<id>/exports/pkg-1/`, `exports/pkg-1/manifest.json`, `scenes/scene-12/graph.json` |
| token | `Bearer <value with a digit>`, MCP tokens (`sgt_...`), `session=`, `token=`, `secret=`, `api_key=`, `password=` and similar with a value of 8+ characters carrying a digit, provider keys with a fixed prefix (`sk_live_`, `sk_test_`, `ghp_`, `github_pat_`, `xoxb-`, `AKIA`, `AIza`, `whsec_`), hex runs of 32+, and base64/base64url runs of 20+ with a 16+ character piece mixing letters and digits | `sgt_AbCd0123...`, a SHA-256 hex digest |
| URL with query | any `scheme://...?...` | a signed download URL |

The object-key patterns follow the Worker's real key layouts:
`users/<userId>/models/<jobId>.<ext>` (generation results and thumbnails),
`users/<userId>/layouts/<jobId>/...`, `users/<userId>/worlds/<objectId>/<jobId>/...`
and `users/<userId>/worlds/scans/<id>.spz`, `users/<userId>/exports/<packageId>/...`
(handoff packages), `users/<userId>/<YYYY-MM-DD>/<assetId>.<ext>` (uploads), and
the package-internal `models/<objectId>.glb` and `cut-lists/<objectId>.csv`.

Non-canonical spellings are caught too. The detector scans the text as
written and also a normalized copy: NFKC (fullwidth `＠` and `／` become ASCII),
invisible characters such as zero-width spaces removed, percent-encoding
decoded (`users%2F...`, `ops%40example.test`, `a%3Fsig%3D...`), `\`, `∕` and
other slash look-alikes read as `/`, spaces around `/` dropped, and defanged
`[.]` and `[at]` restored. On readback, spans are replaced in the text as
written; if the normalized copy still carries a shape, the normalized text is
redacted instead, and failing that the whole value reads `[redacted]`.

Kept readable on purpose: user ids (UUIDs, whose hyphen-separated pieces are
at most 12 characters), dates and ticket references such as
`Ticket-OPS-2026-12-09-rotation`, route patterns (`/api/admin/grants/:userId/revoke`,
`/api/worlds/scans/upload`; a test checks every registered `/api/` route),
prose that only starts like a key (`users/admins/support`,
`models/layouts/worlds`), version paths (`v2/config.json`),
paths without an id segment (`docs/super-admin.md`), `@oncall` and plain prose.
A file path with an id-like segment, such as `ABC-123/review.pdf`, is refused
like `/tmp/job-77/layout.json`: the detector cannot tell a ticket number from
a job id.
The detector errs towards refusing: a reason refused by mistake can be
reworded, a leaked key cannot be taken back.

### Invariants the database enforces

Migration `0013_admin.sql` installs these triggers on `admin_grants`, so they
hold for every writer, not only the Worker:

| Trigger | Refuses |
| --- | --- |
| `admin_grants_no_delete` | any `DELETE`: grant history is permanent |
| `admin_grants_no_replace_id` | an insert reusing an existing grant id, so `INSERT OR REPLACE` (or an upsert) cannot overwrite or un-revoke a grant |
| `admin_grants_one_active` | an active grant for a user who already holds one, before the partial unique index could let `INSERT OR REPLACE` delete the existing row (its message contains `UNIQUE`, which the API answers 409) |
| `admin_grants_bootstrap_once` | a grant with no issuer (`granted_by IS NULL`) once any grant, active or revoked, exists |
| `admin_grants_subject` | a grant whose `google_sub` is not the user's current `users.google_id` |
| `admin_grants_issuer` | a grant issued by a user who holds no usable grant |
| `admin_grants_revoke_only` | any update other than one revocation with revoker and a 1-500 character reason; un-revoking; changing an original column |
| `admin_grants_revoker` | a revocation by a user who holds no usable grant |
| `admin_grants_last_usable` | revoking the last usable grant |

Column checks require `google_sub` of 1 to 255 characters and a trimmed
`reason` of 1 to 500. `user_id`, `granted_by` and `revoked_by` reference
`users` with `ON DELETE RESTRICT`, so an account named in grant history
cannot be deleted.

`INSERT OR REPLACE` resolves a conflict by deleting the existing row, and
SQLite fires no delete trigger for that (`recursive_triggers` is off), so
`admin_grants_no_delete` and `admin_grants_revoke_only` alone would not stop
it. The two insert triggers above refuse the insert before any conflict
resolution runs, the same way `admin_audit_no_replace` guards the audit trail.

**Assumption: `users.google_id` of a grant holder does not change.** "Usable"
compares the grant's subject with the user's current `google_id`, and no
trigger guards that column, so a statement that changes it can leave no usable
grant even though `admin_grants_last_usable` holds. The Worker's only write
to `google_id` is the Google link, which sets it only `WHERE google_id IS
NULL`, so no application path does this. A hand-written change to an admin's
`google_id` is exactly the situation the recovery procedure below repairs.

### Recovery if no usable admin remains

There is deliberately no API for it. This can happen when the only admin's
Google identity changes or their account is lost. An owner with write access
to the target's D1 database restores access by hand:

1. Pick the user to restore by **user id**. They must sign in with Google
   once first, so `users.google_id` holds their current subject. Look both
   up without printing anything else:

   ```sh
   npx wrangler d1 execute DB --remote --env <environment> --config wrangler.toml \
     --command "SELECT id, google_id FROM users WHERE id = '<user-id>'"
   ```

2. The database triggers refuse exactly this change (a second grant with no
   issuer, a revocation by someone with no usable grant, revoking the last
   usable grant), so recovery lifts those three triggers for one command and
   reinstalls them in the same command. Revoke any stale active grant for
   that user (recorded as revoked by the user themself), insert a grant bound
   to the current subject and an audit row saying why. Replace the final
   comment with the three `CREATE TRIGGER admin_grants_bootstrap_once`,
   `admin_grants_revoker` and `admin_grants_last_usable` statements copied
   verbatim from `migrations/0013_admin.sql`:

   ```sh
   npx wrangler d1 execute DB --remote --env <environment> --config wrangler.toml --command "
     DROP TRIGGER admin_grants_bootstrap_once;
     DROP TRIGGER admin_grants_revoker;
     DROP TRIGGER admin_grants_last_usable;
     UPDATE admin_grants SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            revoked_by = user_id, revoke_reason = 'manual recovery'
      WHERE user_id = '<user-id>' AND revoked_at IS NULL;
     INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
       SELECT lower(hex(randomblob(16))), id, google_id, NULL,
              strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'manual recovery: <ticket reference>'
         FROM users WHERE id = '<user-id>' AND google_id IS NOT NULL;
     INSERT INTO admin_audit (id, at, actor_user_id, action, target, reason, outcome)
       VALUES (lower(hex(randomblob(16))), strftime('%Y-%m-%dT%H:%M:%fZ','now'), NULL,
               'admin.grant', '<user-id>', 'manual recovery: <ticket reference>', 'success');
     -- the three CREATE TRIGGER statements from migrations/0013_admin.sql"
   ```

   Then check that the grant and the audit row exist (`SELECT` them by user
   id) and that all nine triggers are back before going on:

   ```sh
   npx wrangler d1 execute DB --remote --env <environment> --config wrangler.toml \
     --command "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'admin_grants_%'"
   ```

   `worker/test/admin.test.ts` runs these statements against the local
   migration and checks the triggers enforce again afterwards.

3. The user signs in with Google again and checks `GET /api/admin/overview`
   is 200; then `GET /api/admin/audit` shows the manual row.

Use placeholders only as shown: a user id and a ticket reference, never an
address or a name, in the command, the reason or the ticket.

## Audit trail

`admin_audit` records `admin.bootstrap`, `admin.grant`, `admin.revoke` and
`admin.denied`, with the acting user id, target, reason, outcome
(`success`, `refused`, `denied`) and the request's correlation id.

- Append-only. No code updates or deletes rows, and database triggers abort
  any `UPDATE`, `DELETE` or `INSERT OR REPLACE` on the table.
- Every privilege change and its audit row are written in one D1 batch (one
  transaction): grant, revoke and bootstrap. Each change is conditional
  (bootstrap on no history, grant and revoke on the actor's authority), and
  the audit insert is itself conditional on the change (`INSERT ... SELECT
  ... WHERE changes() > 0`), so a refused change writes no success row, and a
  failing audit insert rolls the change back.
- Refused grant or revoke attempts (unknown target, duplicate, last grant,
  actor no longer authorized) are recorded with outcome `refused`. Requests
  rejected as malformed (no reason) are not.
- A denied attempt records the method and route pattern, never the concrete
  path. Denied attempts by signed-in users are recorded at most **once per
  user per minute**, so a refused caller cannot flood the trail. The check and
  the write are one `INSERT ... SELECT ... WHERE NOT EXISTS` statement, so a
  burst of concurrent refusals still writes one row. Every denied request
  is still refused. Anonymous requests (401) have no actor and are not audited;
  they appear in the request rollups.
- Admin reads (overview, incidents, audit, grants list) write no audit row.

`GET /api/admin/audit?actor=&action=&from=&to=&cursor=` returns 50 entries per
page, newest first. `from` is inclusive and `to` exclusive (ISO timestamps).
Pass `nextCursor` back as `cursor` for the next page. There is no `target`
or `reason` filter, and unknown parameters are ignored, so a redacted value
cannot be confirmed by filtering on a guessed raw value.

## Request telemetry (#127)

`worker/middleware/telemetry.ts` runs first on `/api/*`. The focused follow-up
uses the existing console/overview implementation from PR166.

- **Correlation.** Bounded Cloudflare-shaped inbound `cf-ray` values are reused;
  absent/malformed values receive a cryptographic UUID. Arbitrary inbound
  `x-correlation-id` values are ignored. The response header and HTTP error body
  share the ID; JSON-RPC uses its standard `error.data.correlationId` extension
  while preserving `jsonrpc`, `id`, `code` and `message`. Successful RPC results
  and notifications are unchanged. Ray IDs can repeat and are not identities,
  authorization or audit-event keys. [Cloudflare headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/),
  [JSON-RPC error objects](https://www.jsonrpc.org/specification#error_object).
- **Rollups.** `request_rollups` retains UTC ISO minute, a closed route group
  (the existing `route` column), HTTP status class, count, total and maximum
  milliseconds. SQL guards reject arbitrary route dimensions. Known collections
  map to fixed groups; unknown handlers share `(unmatched)`. Token/live-link management uses `/api/integrations`, keeping `/api/mcp` protocol failure counts unchanged. No raw parameter,
  query, body, cookie, IP, user/scene/project ID or exception text is a dimension.
- **Samples.** 5xx samples are capped to the latest 500 and time-pruned after
  14 days. They contain correlation, time, group, status and duration. No job or
  export ID is inferred from the URL, regardless of its format. Explicit
  internal server incident context remains supported for the parent overview
  API; public request content cannot set that context. A repeated Ray ID updates
  its latest sample while all requests still increment rollups. 4xx are counted
  but not sampled. This is best-effort sampling, not a complete incident history.
- **Auth.** `auth_events` uses closed success/failure/provider and rate-limiter
  kinds. Password registration includes automatic sign-in. No credential,
  email, Google subject, OAuth state or token is recorded.
- **HTTP boundaries.** Health polling and successful WebSocket upgrades do not
  contribute rollups. Upgrades still carry a correlation header; failed upgrade
  requests are counted as HTTP failures. Streaming success bodies are preserved.
  Error preparation is bounded to 64 KiB; malformed/oversized errors receive a
  generic correlated envelope at their original status. HEAD has no body.
- **Coalescing.** A request only adds to an in-memory buffer per isolate (per
  D1 binding); one flush at a time writes it, one D1 batch after another,
  each carrying everything that arrived while the previous one ran. A flush
  runs in the `waitUntil` of the request that started it and stops after 8
  batches, so that invocation makes at most 8 write batches plus the hourly
  prune batch; D1 counts a `batch()` as one query against its per-invocation
  limit ([D1 limits](https://developers.cloudflare.com/d1/platform/limits/)).
  Before its 8th batch the flush hands the buffer over: a request recorded
  while that batch is in flight starts the next flush in its own invocation,
  so for that moment two batches can be in flight. Nothing is left waiting for
  a later request. The D1 write rate is bounded by D1's latency, not by the
  request rate, so a flood of anonymous 401s or 429s adds to counters in
  memory instead of issuing one upsert each. A batch keeps at most 20 new 5xx
  samples; the rest of a burst is counted in the rollup only. Every statement
  still carries the D1 kill-switch condition. Buffered counts are lost if the
  isolate is evicted, or the `waitUntil` cancelled, before their batch runs.
- **Failure.** Writes use `waitUntil` and never await D1 on the response path.
  Storage failures produce no raw exception/content log and do not change the
  response. The test-only `flushTelemetry` hook drains requests made without a
  Worker execution context. Counts can be lost on interruption/background limits;
  they must not be used for billing or durable audit. [Workers context](https://developers.cloudflare.com/workers/runtime-apis/context/).
- **Retention.** Request-driven cleanup and an hourly scheduled handler
  (`17 * * * *`, UTC) prune rollups, auth counters and samples older than 14 days.
  Scheduled cleanup remains active when collection is disabled and during idle
  API traffic. Cleanup failures/delayed scheduling can delay physical removal;
  readers must also filter their requested time window.

### Runtime collection control

Migration `0016_telemetry_control.sql` adds a D1 flag, closed dimension guards,
and clears diagnostic job/export links inferred by the earlier implementation.
It does not alter grant or session schemas. Apply it before deploying this
follow-up. The owner can change collection without a Worker redeploy:

```sql
UPDATE telemetry_control SET enabled=0 WHERE name='TELEMETRY';
-- Resume only when intended:
UPDATE telemetry_control SET enabled=1 WHERE name='TELEMETRY';
```

The existing Worker variable `TELEMETRY=off` is an additional hard-off.
Binding-variable changes follow the platform's version/deployment process; the
D1 flag is the no-redeploy control. Correlation IDs and scheduled retention stay
available while off. Overview API/auth sections then report `unavailable`, and
other sections still load. No owner SQL or production deployment was performed.

### Reproducible local overhead

```sh
node --import tsx script/benchmark-api-telemetry.ts /tmp/telemetry-benchmark.json
```

The script uses real local workerd/D1, an external high-resolution Node clock,
and complete loopback HTTP responses. It alternates baseline/instrumented
requests to the same synthetic handler, excludes 30 warmup pairs, runs three
rounds of 200 pairs, and reconciles all 630 background writes. It has no provider
bindings, secrets, paid calls, real identities or production resources. The
report includes raw per-round medians and explicitly checks the local 5 ms
added-p50 target. This is warm synthetic local overhead, not production latency,
cold-start or physical-device performance. The committed evidence report is
`docs/evidence/api-telemetry-local.json`. The final middleware measurement on Apple M3 Pro / Node v24.22.3 was **0.156 ms added p50**, with all **630** background writes reconciled, below the local **5 ms** target. Repeat measurements will vary.

## Operations overview (#128)

`GET /api/admin/overview` returns a `contractVersion` (currently **3**) and
nine sections. Each has `status`, `asOf`, `sourceAsOf` and `reason`, and is
computed independently: a section whose source fails is `unavailable` with a
reason while the others load. A source that is missing is never shown as
zero; `unavailable` sections carry no `data`. The full shape is under
"Response contract" below.

### Freshness

- `asOf` is when the section was **computed** (query time). It says nothing
  about whether the underlying data is current.
- `sourceAsOf` is the **newest timestamp in the data the section read**, or
  `null` when that source holds no rows (and on every `unavailable` section
  whose source could not be read):

  | Section | `sourceAsOf` |
  | --- | --- |
  | `api` | start of the newest `request_rollups` minute |
  | `queue` | newest `updated_at` of any generation job or export package |
  | `providers` | newest completion (or update) of any job that names a provider |
  | `usage` | newest `created_at` among users, scenes and generation jobs |
  | `storage` | query time: the probes are live measurements |
  | `exports` | newest `updated_at` of any export package |
  | `auth` | start of the newest `auth_events` minute |
  | `connectors` | newest creation, use or revocation of an MCP token |
  | `capabilities` | finish time of the newest provider run read (last 30 minutes); `null` when none, since settings are read live at `checkedAt` |
  | `schedule` | newest recorded end, good or bad, of any hourly job; `null` before the first |

  Timestamps are whole seconds (or whole minutes for rollups), UTC, ISO 8601.
- **Stale collection is not a measured zero.** When telemetry is on and rollups
  exist but none falls inside the 60-minute window, the `api` section is
  `degraded` with reason `no telemetry in the last 60 minutes`, and
  `requests`, `errors5xx`, `errors4xx`, `p50Ms`, `maxMs` and `byRoute` are
  `null`, not `0` or `[]`. `recentErrors` (its own 24-hour sample) still
  loads. A `0` in a fresh `api` section is a measurement: at least one rollup
  was written inside the window. (Every admin request is itself recorded, so
  on a live deployment a stale `api` section means the collector has stopped
  writing.)
- The console marks a section `stale` when `asOf` is over 5 minutes old (a
  refresh failed), and shows `sourceAsOf` as "newest data ... ago" beside it.

| Section | Source | `degraded` when |
| --- | --- | --- |
| `api` | `request_rollups`, last 60 minutes; `recentErrors` is the newest 10 samples of the last 24 hours | any 5xx in the window |
| `api` (stale) | as above | no rollup inside the window while telemetry is on (figures `null`) |
| `queue` | `generation_jobs` and `export_packages` by status; generation retry chains (`retry_of`) | the oldest queued item of either workload has waited over 10 minutes, or any generation job was interrupted in the last 24 hours |
| `providers` | provider register, adapter registry, presence of each adapter's secrets, job outcomes of the last 24 hours | any registered provider is not configured, or one failed more jobs than it completed |
| `usage` | `users`, `scenes`, `generation_jobs` | never |
| `storage` | a `SELECT 1` on D1 and a `head` of a key that never exists on R2 | either probe fails |
| `exports` | `export_packages`; `recentFailures` is the newest 10 failures (owner-cancelled packages excluded) of the last 7 days | any export failed (not cancelled) in the last 24 hours, or the oldest queued export has waited over 10 minutes |
| `auth` | `auth_events` and unexpired `sessions` | any sign-in attempt was rate limited in the last 24 hours, or at least 10 failed sign-ins outnumber the successful ones |
| `connectors` | `api_tokens`; MCP errors from `request_rollups` | any 5xx on `/api/mcp` in the last 24 hours |
| `capabilities` | the #132 inventory (`docs/capabilities.md`): settings and bindings present, provider register, price table, finished `generation_jobs` of the last 30 minutes | any capability is `unconfigured` here or `unavailable` (provider failing), or provider runs could not be read. `disabled` (a product decision) never degrades it |
| `schedule` | `scheduled_runs` (#1323): when each hourly job last worked and last failed | a job has not worked for 2 hours 10 minutes, or its last run failed |

`unavailable` reasons: `telemetry is switched off`, `no request telemetry
recorded yet`, `no sign-in telemetry recorded yet`, `source query failed`.

Notes on individual numbers:

- `api.p50Ms` is an **approximation**. Rollups keep sums, not samples, so it is
  the average duration of the route and status group in which the middle
  request falls. `maxMs` and `avgMs` are exact.
- A provider is `configured` when every secret and binding its adapters need is
  present. Each provider row carries its own `status`: an unconfigured provider
  is `unavailable` with reason `not configured` and `failedLast24h` /
  `succeededLast24h` of `null` (not `0`: it ran nothing because it cannot
  run); a configured one is `degraded` (reason `failed more jobs than it
  completed in the last 24 hours`) when its failures in the last 24 hours
  outnumber its completions, otherwise `ok`. Neither the variable names nor
  any value are returned.
- Queue retries (generation only). A retry creates a new job row whose
  `retry_of` names the failed job (migration `0012_job_retry_idempotency.sql`,
  one continuation per failed job) and marks the old row `superseded_by`.
  `retriedLast24h` counts continuations **created** in the last 24 hours;
  `awaitingRetry` counts continuations still `queued` (a retry was requested
  and has not started). Both are exact, platform-wide counts with no ids.
  Exports retry only as queue-message redeliveries, which D1 does not record,
  so both fields are `null` on the `export` workload, not `0`. Queue-level
  redeliveries of a generation start (`message.retry`) are not counted either.
- Stopped statuses (contract 3). `blockedLast24h`, `interruptedLast24h` and
  `cancelledLast24h` count #159's terminal statuses (migration 0014) reached
  in the last 24 hours; they are never counted as queued, running, failed or
  succeeded. An `interrupted` job is work lost mid-flight and degrades the
  `queue` section (reason `N generation job(s) interrupted in the last 24
  hours`); `blocked` jobs never started and `cancelled` ones were their
  owner's choice, so both are reported without degrading it. Exports have no
  blocked or interrupted state (`null`). An export cancelled by its owner
  (#160, migration 0015) keeps status `failed` with `cancelled_at` set; every
  admin read reports it as `cancelled`, as the product API does: it counts in
  `cancelledLast24h` (queue workload and `exports` section), never in
  `failedLast24h`, is not listed in `recentFailures`, does not degrade the
  `exports` section, and the incident drill-down gives its status as
  `cancelled`.
- `usage.credits*` sum the quotes recorded on job rows created in the window,
  the same rule as the owner's own usage report.
- `auth.rateLimitedLast24h` counts refusals by the sign-in limiter only.
- `connectors.mcpErrorsLast24h` counts HTTP 4xx and 5xx answers on `/api/mcp`.
  Tool errors returned inside a 200 JSON-RPC response are not counted. It is
  `null` when telemetry is off or empty.

`GET /api/admin/recovery` (#131) returns the read-only recovery report in the
same section envelope, on demand only; see `docs/recovery-drills.md`.

`GET` and `POST /api/admin/world-copies` (#1111) list the worlds whose files are still at the
World API and copy them, once storage is approved; see `docs/world-copies.md`.

`GET /api/admin/incidents/:correlationId` returns one sampled 5xx request with
the job or export it concerned, by id, kind and status only; 404 when the id
was not sampled (a 4xx, or older than the newest 500).

### Response contract

For the console (#129). `contractVersion` is `ADMIN_CONTRACT_VERSION` in
`shared/admin.ts`; the console's copy of these types is
`client/src/components/admin/api.ts`. Version history:

- **1** (no `contractVersion` field): sections with `status`, `asOf`,
  `reason`, `data`.
- **2**: adds `contractVersion`, `sourceAsOf` on every section, `status` on
  each provider row, `retriedLast24h` and `awaitingRetry` on each queue
  workload; unconfigured providers' counts and stale `api` window figures
  become `null`. A version-1 reader that treats `null` as "not reported" keeps
  working; the console says so when a server reports a version newer than
  the one it reads.
- **3** (from the unpushed review fixes `d798402`): each queue workload adds
  `blockedLast24h`, `interruptedLast24h`, `cancelledLast24h` (`null` where
  the workload has no such status); `exports` adds `cancelledLast24h`; an
  owner-cancelled export is no longer counted in `failedLast24h` or listed in
  `recentFailures`; interrupted generation jobs degrade `queue`. A version-2
  reader keeps working but its export failure counts were inflated by
  cancellations.

```ts
type Status = "ok" | "degraded" | "unavailable";
type Section<T> = {
  status: Status;
  asOf: string;               // ISO, query time
  sourceAsOf: string | null;  // ISO, newest source timestamp; null = no rows / unreadable
  reason: string | null;      // null when ok
  data?: T;                   // absent when unavailable
};

GET /api/admin/overview -> {
  contractVersion: 3;
  generatedAt: string;
  sections: {
    api: Section<{
      windowMinutes: number;                    // 60
      requests: number | null;                  // null = stale collection
      errors5xx: number | null;
      errors4xx: number | null;
      p50Ms: number | null;                     // approximate; null = no samples
      maxMs: number | null;
      byRoute: { route: string; requests: number; errors5xx: number; avgMs: number }[] | null; // top 20
      recentErrors: { correlationId: string; route: string; status: number; at: string }[];  // newest 10, 24 h
    }>;
    queue: Section<{ workloads: {
      workload: "generation" | "export";
      queued: number; running: number;
      oldestQueuedSeconds: number | null;       // null = nothing queued
      failedLast24h: number; succeededLast24h: number;  // export: cancelled packages excluded
      blockedLast24h: number | null;            // null = no such status (export)
      interruptedLast24h: number | null;        // null = no such status (export)
      cancelledLast24h: number | null;
      retriedLast24h: number | null;            // null = not recorded (export)
      awaitingRetry: number | null;             // null = not recorded (export)
    }[] }>;
    providers: Section<{ providers: {
      id: string;
      status: Status;                           // unavailable = not configured
      configured: boolean;
      reason: string | null;                    // "not configured" | degradation | null
      failedLast24h: number | null;             // null when not configured
      succeededLast24h: number | null;
    }[] }>;
    usage: Section<{
      users: number; newUsers7d: number; scenes: number; jobsLast24h: number;
      creditsLast24h: number; creditsLast30d: number;
      tiers: { concept: number; studio: number; production: number };
    }>;
    storage: Section<{ d1: Probe; r2: Probe }>;   // Probe = { ok: boolean; latencyMs: number | null }
    exports: Section<{
      failedLast24h: number; succeededLast24h: number; cancelledLast24h: number; queued: number;
      oldestQueuedSeconds: number | null;
      recentFailures: { packageId: string; kind: string; at: string }[]; // newest 10, 7 days
    }>;
    auth: Section<{ signInsLast24h: number; failedSignInsLast24h: number; rateLimitedLast24h: number; activeSessions: number }>;
    connectors: Section<{ activeTokens: number; revokedTokens: number; tokensUsedLast24h: number; mcpErrorsLast24h: number | null }>;
    // #132, optional: absent from earlier servers, and the console then shows it as not reported.
    capabilities?: Section<{
      contract: "scenographist.capabilities/v1"; environment: string; checkedAt: string;
      counts: Record<"available" | "disabled" | "unconfigured" | "unavailable", number>;
      providerRunsRead: boolean;  // false: settings states exact, provider failures not shown
      capabilities: { id: string; area: string; label: string; state: string; reason: string; message: string;
        since: string | null; provider: string | null; requires: string[]; missing: string[] }[]; // names, never values
    }>;
  };
}

GET /api/admin/incidents/:correlationId -> {
  correlationId: string; route: string; status: number; at: string; durationMs: number;
  job: { id: string; kind: string; status: string } | null;
  export: { id: string; kind: string; status: string } | null;  // status "cancelled" when cancelled_at is set
} | 404

GET /api/admin/audit?actor=&action=&from=&to=&cursor= -> {
  entries: { id: string; at: string; actorUserId: string | null; action: string;
             target: string | null; reason: string | null;   // private shapes redacted
             outcome: "success" | "refused" | "denied"; correlationId: string | null }[];
  nextCursor: string | null;
}

GET /api/admin/grants -> { grants: Grant[] }
POST /api/admin/grants { userId, reason } -> 201 { grant: Grant }
POST /api/admin/grants/:userId/revoke { reason } -> { grant: Grant }
type Grant = { userId: string; grantedAt: string; grantedBy: string | null;
               revokedAt: string | null; revokedBy: string | null;
               reason: string | null };                       // private shapes redacted
```

Errors are `{ "error": string, "correlationId": string }` with the status
codes listed under "Granting and revoking".

## Alerts (#1123)

When a section changes state, operators can be told without opening the console. Once an hour the
Worker compares every section with what it last sent and posts the changes as one message.

- **Off until a destination is set:** `npx wrangler secret put ALERT_WEBHOOK_URL`. It is an https
  address that takes `{"text": "..."}`, such as a Slack incoming webhook. Which one is an owner decision.
  The overview says whether alerting is on, off or set wrongly.
- One change is sent once, and so is the recovery. A new kind of problem in a section that is already
  degraded is a change; a higher count of the same problem is not.
- An hour without any request changes nothing, because nothing was measured. A rate-limited sign-in is
  ordinary and is not sent. A single server error is sent.
- Sections already degraded when alerting is turned on are sent
  the first time. A section that changes and changes back within the hour is not sent.
- A message has the environment, section names, states and the reasons shown in the console. No account,
  prompt, address or id.
- If the message is not accepted, the job counts as failed under Hourly jobs, and the same changes are
  sent an hour later. `/api/ready` ignores this job, because the app itself still works.
- If the database cannot be read, that is sent every hour until it can.
- **It cannot report its own silence.** If the hourly schedule or Cloudflare stops, nothing is sent. That
  needs a check from outside (#1323).

## Service notices (#1323)

An operator can tell customers about a problem without a release. `/admin/notices` posts a
notice with a severity (`info`, `maintenance`, `degraded`, `outage`), the affected area, a text of
plain words and an optional start and end. It shows above every signed-in page, on the sign-in page
and where an account could not be checked, within about 45 seconds at most. The landing page, the
public guides and review links do not show it. In the app a person can hide it until the page is loaded again.
Planned maintenance shows from 7 days before it starts.

- Posting and ending need an active super admin grant. Both are written to the audit trail
  (`notice.post` with the text, `notice.end`) in the same transaction as the change.
- A posted text cannot be edited. End the notice and post a new one, so the record stays true.
- `GET /api/notices` is public and holds only the notices that apply now, without who posted them.
  It allows 100 requests a minute for each network address, counted apart from every other
  request. An office with more than about 50 open tabs may see a new notice late, but can still sign in.
- If the database is down, no notice can be read. Nothing here replaces a status page on
  another host, which is an owner decision (#1323).

## Pause switches and read-only mode (#1329)

`/admin/switches` pauses something without a release. It applies to the next request.

| Switch | For | While paused |
| --- | --- | --- |
| Generation | Everyone, a plan or an account | No breakdown, chat reply, image or 3D job starts. Accepted jobs finish |
| `generation.<provider>` | The same | That generator only. `workersai` is images, chat replies, breakdowns and scene commands. Set through `POST /api/admin/switches`, not on the page |
| Checkout | The same | No new payment starts, for a plan or for credits. Paid plans, the billing portal and Stripe's messages go on |
| New accounts | Everyone | Nobody can sign up, by email, Google or X. Existing accounts sign in |
| Saving changes | Everyone | **Read-only mode.** Work can be opened; everything that would save is refused, in open editors too |

- The most specific setting applies: account, then plan, then everyone. The plan is the one the person has now, also when an operator gave it. To launch a generator to
  a few people, pause it for everyone and set it to on for their account ids. That does not lift a pause
  of all generation.
- **Everyone can read the reason.** An email address or a link with a query is refused, but a name or a
  phone number is not noticed.
- A refusal is a 503 with the reason you typed. `GET /api/capabilities` says `paused`, and
  read-only mode shows as a notice on every page.
- Read-only mode also refuses connected tools and Stripe's messages; Stripe sends those
  again for up to three days. It holds back the final deletion of things in Recently deleted, of private upload copies and of accounts whose waiting period ended. Signing
  in and out, this console, review passwords, accepted jobs with the results render machines send, and the
  other hourly jobs still write. So do two reads: opening a review link counts the visit, and opening a
  breakdown that stopped long ago marks it failed. So it is **not** the closed state that a [restore](restore-maintenance.md) needs.
- A pause of `generation.workersai-vision` stops only breakdowns that read images.
- Every change is in the audit trail (`switch.set`), in the same transaction.
- A Worker from before this feature ignores every pause. Check them before going back.
- If the table cannot be read, requests that change something fail instead of ignoring a pause.

Any super admin may use every switch. Whether some should need a second person is an owner
decision (#1329, #130).

## What the console never shows

Admin responses contain aggregates, route patterns, provider ids and opaque
user, job and export ids. They never contain email addresses, names, prompts,
scene or project titles, scene contents, asset or R2 keys, review comments,
token labels or hashes, provider job ids, error text, or secret values. Grants
and audit rows identify people by user id only.
`worker/test/admin.test.ts` seeds recognisable private strings into every one
of those places and asserts that none appears in any admin response.

## Ported from #165

PR #165 (`codex/s03-126-admin-grants`) implemented the same issue in parallel
and is closed in favour of this one. Its safeguards that this implementation
lacked were ported, keeping this schema and API (`0013_admin.sql`,
`google_sub`, revoke by user id, `{grant}` responses), which the console, the
overview, the e2e suite and the #127 follow-up depend on. The migration had not
been deployed anywhere, so it was edited in place.

Ported:

- **Database triggers on `admin_grants`** (see "Invariants the database
  enforces"): bootstrap only while no grant has ever existed; grant subject
  must equal the user's `google_id`; issuer and revoker must hold a usable
  grant; a revocation is one-way and every original column is immutable;
  the last usable grant cannot be revoked; no `DELETE`. Also the column checks
  (subject length, reason length) and `ON DELETE RESTRICT` user references.
  #165's last-admin trigger counted active grants; here it counts *usable*
  grants, matching this implementation's stricter API rule.
- **Actor authority rechecked inside each mutation**, bound to the session's
  Google subject, so a revoked actor's in-flight request cannot grant or
  revoke. #165 answered such a request 409; here it is 403 (`refused` in the
  audit), the status the gate itself would have given.
- **Redaction of privileged profile data** in account and MCP contexts, and the
  neutral `Operator` take author.
- **Refusing an admin cookie that arrives with an `Authorization` header.**
- **Canonical path for authenticator selection** (`c.req.path`).
- **Validated Google profile**: well-formed `sub`, boolean-only
  `email_verified`, now also for linking by address. Two differences from
  #165, both safe because unverified data is never trusted: #165 rejected the
  whole profile when `email` was not a valid address (`z.string().email()`)
  or `email_verified` was not a boolean; here `email` is any string and a
  non-boolean `email_verified` counts as unverified, so such a sign-in still
  works as an ordinary one but never bootstraps or links by address.
- **Bootstrap secret kept out of local processes**: `scripts/deployment/local.ts`
  already strips every `SECRET_NAMES` entry, which includes
  `SUPER_ADMIN_BOOTSTRAP_SHA256`; `local.test.ts` now pins it, and
  `scripts/e2e-server.mjs` drops it from the local e2e Worker's environment.
- **Tests**, adapted: database invariants, the manual recovery procedure, an
  actor revoked mid-request, concurrent cross- and self-revocation, concurrent
  duplicate grants, `Authorization` header refusal, encoded admin paths,
  strict Google profile parsing, and redaction across account, MCP and take
  responses including after revocation.

Deliberately not ported:

- **Audit rows written by `AFTER INSERT` / `AFTER UPDATE` triggers on
  `admin_grants`** (#165's `admin_grant_audit` and `admin_revoke_audit`). In
  #165 every grant, bootstrap or revocation row write produced its success
  audit row in the same statement, for any writer. Here the success row is
  written by the Worker in the same batch, conditional on the change
  (`changes() > 0`), so it is atomic for every application path, but a
  hand-written grant or revocation writes no audit row by itself. The one
  hand-written change the runbook allows, the manual recovery, inserts its
  audit row explicitly in the same command. Trigger-written rows would need
  the request's actor, reason and correlation id stored on the grant row
  (#165's extra columns), which this schema and API do not carry.
- **Per-mutation request ids** (#165's `grant_request_id` / `revoke_request_id`,
  `UNIQUE`, with the audit row's id equal to the request id). In #165 they
  deduplicated the middleware's audit row against the trigger's success row
  and let a response lost after commit be traced to its row. Here the partial
  unique index and the one-way revoke already stop a duplicated state change,
  no middleware row duplicates the success row, and a mutation is correlated
  through the audit row's `correlation_id`, which is not unique per mutation.

- **Missing `Origin` allowed.** #165 accepted an unsafe request with no
  `Origin`; this implementation requires `Origin` and a JSON content type, which
  is stricter and stays.
- **An audit row for every admin request**, reads and unknown routes included,
  with a per-request id. This implementation does not audit reads and records
  denials at most once per user per minute, so a refused caller cannot flood
  the trail; the console and its tests depend on that.
- **A `refused` bootstrap row on every matching sign-in after the first.** Once
  any grant exists the trigger makes a match inert; the secret is removed after
  provisioning, and a row per routine operator sign-in would only add noise.
- **Bootstrap failure failing the sign-in (503).** Here a failed bootstrap
  attempt leaves the sign-in working and creates no grant (tested); retrying
  the sign-in retries the bootstrap.
- **Requiring `email_verified` on every admin session.** Authority binds to
  Google's immutable `sub`, which a session records; verification matters only
  where an address is trusted (bootstrap and linking), and both require it.
  Carrying it would add a session column the #127 follow-up does not expect.
- **#165's schema and endpoints** (`auth_context` JSON column, grant ids in
  revoke paths, `/api/admin/session`, `ADMIN_BOOTSTRAP_EMAIL_SHA256`), which
  would break the console and the overview.
- **A Workers AI stub in `worker/test/setup.ts`.** Unrelated to admin
  authorization; the test pool already runs with `remoteBindings: false`.

## Restored from the unpushed review fixes

An audit of main against #166's pre-merge head (`9f06fdb`, `42de899`), the
hand-resolved merge commits (`c642eb2`, `c12d2f1`, `ae2d108`) and the later
review-fix commit `d798402` found four safeguards missing from main. None of
them was lost in the merge: all four exist only in `d798402` (and its
predecessor `69bae90`), which was committed on the local #165-foundation line
of `feat/super-admin-monitoring` and never pushed. The pushed branch ended at
`ae2d108`, which is what #166 merged, and `d798402` is not an ancestor of
main. They are applied here to main's code as it now stands, keeping #172's
deliberate telemetry choices (bounded inbound `cf-ray`, closed route groups,
JSON-RPC `error.data`, the D1 kill switch). No schema change was needed, so
no migration was added.

- **`isSuperAdmin` false with an `Authorization` header.** `/api/auth/user`
  reported `true` for an admin cookie sent with `Authorization: Bearer …`
  while `/api/admin/overview` refused the same request (403). The flag now
  applies the gate's header rule (`worker/routes/auth.ts`).
- **Owner-cancelled exports are not failures.** An export with `cancelled_at`
  set (status kept `failed`, #160) was counted in `failedLast24h`, listed in
  `recentFailures`, degraded the `exports` section and showed as `failed` in
  the incident drill-down. It is now `cancelled` everywhere
  (`EXPORT_STATUS_SQL` in `worker/services/admin/overview.ts`).
- **Generation blocked / interrupted / cancelled counted separately.** The
  queue workloads counted only queued, running, failed and succeeded, so #159's
  statuses vanished and interrupted jobs never degraded the queue. They are
  now separate counts; interrupted degrades `queue`. Contract version 3; the
  console shows the new columns and the exports `Cancelled` figure.
- **Telemetry writes coalesced.** Main issued one `DB.batch` per request,
  anonymous or not; writes are now coalesced as described under "Request
  telemetry", without changing route groups, `cf-ray` handling or the RPC
  error shape.

Each has a test in `worker/test/admin-safeguards.test.ts` that fails with the
change reverted; existing expectations in `worker/test/admin.test.ts`,
`client/src/pages/admin.test.tsx` and `tests/e2e/admin-console.spec.ts` were
updated for contract version 3.

## Release and rollback

Migration `0013_admin.sql` is additive (new tables, two nullable session
columns). It **must be applied before the Worker is deployed**: every sign-in
writes the new session columns, so this Worker against the old schema fails
sign-in. `npm run deploy` does not apply migrations (a deployment preflight
test pins that), so run `npm run db:migrate:remote` for the same target first
and confirm `wrangler d1 migrations list` shows nothing pending; see
[deployment.md](deployment.md#database-initialization-and-migration-history). Rollback is the previous Worker; it ignores the new tables and
columns. Provisioning the first operator is a separate, private step after the
server-side check is live and verified.
