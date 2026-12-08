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
- `GET /api/auth/user` returns `isSuperAdmin`, true only for a session that
  passes the check above. It is a display hint for the client; the server
  never trusts it.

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

## Bootstrap: the first operator

No grant exists on a new deployment, and only an admin can grant. The first
grant is created by the Google callback, once, when **all** of these are true:

- the Worker secret `SUPER_ADMIN_BOOTSTRAP_SHA256` is set to 64 hex characters;
- Google reports the signing-in address as verified (`email_verified`);
- the SHA-256 of that address (trimmed, lowercased) equals the secret, compared
  in constant time;
- `admin_grants` has never held a row, active or revoked.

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
  once cannot leave none.
- `reason` is required, trimmed, 1 to 500 characters, and must not contain
  an email address: text with an `@` followed by a domain name (for example
  `name@example.test`, or `@ example.test`) is refused with 400 and nothing is
  written. Refer to people by user id. An `@` not followed by a domain
  (`@oncall`) is ordinary text.
- `GET /api/admin/grants` lists every grant, active and revoked, by user id.

If a granted user's Google identity changes, their grant stops matching.
Revoke it and grant again.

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

2. Revoke any stale active grant for that user, then insert a grant bound to
   the current subject and an audit row saying why, in one command. Then
   check that both the grant and the audit row exist (`SELECT` them by user
   id) before going on:

   ```sh
   npx wrangler d1 execute DB --remote --env <environment> --config wrangler.toml --command "
     UPDATE admin_grants SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            revoke_reason = 'manual recovery' WHERE user_id = '<user-id>' AND revoked_at IS NULL;
     INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
       SELECT lower(hex(randomblob(16))), id, google_id, NULL,
              strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'manual recovery: <ticket reference>'
         FROM users WHERE id = '<user-id>' AND google_id IS NOT NULL;
     INSERT INTO admin_audit (id, at, actor_user_id, action, target, reason, outcome)
       VALUES (lower(hex(randomblob(16))), strftime('%Y-%m-%dT%H:%M:%fZ','now'), NULL,
               'admin.grant', '<user-id>', 'manual recovery: <ticket reference>', 'success');"
   ```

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
  transaction): grant, revoke and bootstrap. For revoke and bootstrap, whose
  change is conditional, the audit insert is itself conditional on the change
  (`INSERT ... SELECT ... WHERE changes() > 0`), so a refused change writes no
  success row, and a failing audit insert rolls the change back.
- Refused grant or revoke attempts (unknown target, duplicate, last grant) are
  recorded with outcome `refused`. Requests rejected as malformed (no reason)
  are not.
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
Pass `nextCursor` back as `cursor` for the next page.

## Request telemetry (#127)

`worker/middleware/telemetry.ts` runs first on `/api/*`.

- **Correlation id.** A fresh random UUID (`crypto.randomUUID()`) for every
  request. Inbound headers, `cf-ray` included, are caller-controlled and are
  neither used nor recorded. Returned as the `x-correlation-id` header on every
  API response (WebSocket upgrades excepted) and as `correlationId` in every
  JSON error body, except on `/api/mcp`: JSON-RPC bodies keep their exact
  shape there, and the id is in the header only.
- **Rollups.** One row per minute, route and status class in
  `request_rollups`: count, total and maximum duration. `route` is the matched
  route *pattern* (`/api/scenes/:id`); requests that match no route share the
  label `(unmatched)`.
- **Error sample.** Each 5xx response leaves one row in `request_errors`
  (correlation id, time, route pattern, status, duration, and the job or
  export id when the route is a job or export route and the path segment looks
  like an opaque id, `^[A-Za-z0-9_-]{8,64}$`; anything else is stored as
  null). Capped to the newest 500.
  4xx responses are counted in the rollups but not sampled.
- **Auth counters.** `auth_events` counts sign-in successes and failures by
  method, and rate-limit refusals by limiter name, per minute.
- **Not recorded:** `/api/health`, WebSocket upgrades.
- **Never stored:** user ids, addresses, IPs, concrete paths, query strings,
  headers or bodies. The tables have no column for them.
- **Retention.** Rollups and counters older than 14 days are deleted, and the
  error sample trimmed, at most once an hour per isolate on the back of an
  ordinary write.
- **Failure.** The write happens after the response, in `waitUntil`, and
  swallows its own errors. It cannot fail or delay a request.
- **Kill switch.** Set the variable `TELEMETRY` to `off` to stop all telemetry
  writes without a deploy. Correlation ids are still issued. The overview then
  reports the API and auth sections as unavailable.

Durations are wall-clock milliseconds as the Worker observes them. The Workers
clock advances only across I/O, so they measure time spent waiting on D1, R2,
Durable Objects and providers, not CPU time.

Local measurement of the added latency (400 interleaved requests to an
authenticated D1-backed route in the test runtime, 1 ms clock resolution):
p50 2 ms with telemetry and 2 ms without; p95 4 ms and 4 ms; means 2.56 ms and
2.12 ms.

## Operations overview (#128)

`GET /api/admin/overview` returns eight sections. Each has `status`, `asOf`
and `reason`, and is computed independently: a section whose source fails is
`unavailable` with a reason while the others load. A source that is missing is
never shown as zero; `unavailable` sections carry no `data`.

| Section | Source | `degraded` when |
| --- | --- | --- |
| `api` | `request_rollups`, last 60 minutes; `recentErrors` is the newest 10 samples of the last 24 hours | any 5xx in the window |
| `queue` | `generation_jobs` and `export_packages` by status | the oldest queued item of either workload has waited over 10 minutes |
| `providers` | provider register, adapter registry, presence of each adapter's secrets, job outcomes of the last 24 hours | any registered provider is not configured, or one failed more jobs than it completed |
| `usage` | `users`, `scenes`, `generation_jobs` | never |
| `storage` | a `SELECT 1` on D1 and a `head` of a key that never exists on R2 | either probe fails |
| `exports` | `export_packages`; `recentFailures` is the newest 10 of the last 7 days | any export failed in the last 24 hours, or the oldest queued export has waited over 10 minutes |
| `auth` | `auth_events` and unexpired `sessions` | any sign-in attempt was rate limited in the last 24 hours, or at least 10 failed sign-ins outnumber the successful ones |
| `connectors` | `api_tokens`; MCP errors from `request_rollups` | any 5xx on `/api/mcp` in the last 24 hours |

`unavailable` reasons: `telemetry is switched off`, `no request telemetry
recorded yet`, `no sign-in telemetry recorded yet`, `source query failed`.

Notes on individual numbers:

- `api.p50Ms` is an **approximation**. Rollups keep sums, not samples, so it is
  the average duration of the route and status group in which the middle
  request falls. `maxMs` and `avgMs` are exact.
- A provider is `configured` when every secret and binding its adapters need is
  present. An unconfigured provider reads `configured: false` with reason
  `not configured`; neither the variable names nor any value are returned.
- `usage.credits*` sum the quotes recorded on job rows created in the window,
  the same rule as the owner's own usage report.
- `auth.rateLimitedLast24h` counts refusals by the sign-in limiter only.
- `connectors.mcpErrorsLast24h` counts HTTP 4xx and 5xx answers on `/api/mcp`.
  Tool errors returned inside a 200 JSON-RPC response are not counted. It is
  `null` when telemetry is off or empty.

`GET /api/admin/incidents/:correlationId` returns one sampled 5xx request with
the job or export it concerned, by id, kind and status only; 404 when the id
was not sampled (a 4xx, or older than the newest 500).

## What the console never shows

Admin responses contain aggregates, route patterns, provider ids and opaque
user, job and export ids. They never contain email addresses, names, prompts,
scene or project titles, scene contents, asset or R2 keys, review comments,
token labels or hashes, provider job ids, error text, or secret values. Grants
and audit rows identify people by user id only.
`worker/test/admin.test.ts` seeds recognisable private strings into every one
of those places and asserts that none appears in any admin response.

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
