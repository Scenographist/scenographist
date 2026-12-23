# Ingestion API (SCENO-INT-19, #599)

The authenticated entry point of the intelligence stack: `POST /v1/batches/<kind>`.
It accepts signed batches from the collector and the reviewer only, verifies
them, keeps the bytes in quarantine and records each batch once.

- Code: `intelligence-worker/src/` (`index.ts` Worker entry, `ingest.ts` the
  handler, `verify.ts` the WebCrypto signature check, `stores.ts` D1 and R2).
- Tables: `intelligence-worker/migrations/0001_ingestion.sql` (INTEL_DB) and
  `intelligence-worker/keys-schema.sql` (INTEL_KEYS, created by the owner).
- Tests: `npm run test:intelligence-worker` (local emulation) and
  `tsc -p tsconfig.intelligence-worker.json` (part of `npm run check`).
- Plan and bindings: `docs/intelligence/resource-plan.json` (#598). Signing and
  reasons: `docs/intelligence/authority.md` (#582). Records: `schemas.md` (#583).
  Parsing and redaction: `bounded-input.md` (#587).

Nothing here is deployed or provisioned. The example Wrangler file cannot
deploy (placeholder ids, no route), and no workflow or script runs Wrangler on
this Worker.

## Contract

Versioned as `sceno.intelligence.ingestion/v1`. Every response body is JSON
with `contract` set to that value, and `cache-control: no-store`.

**Request.** `POST /v1/batches/<kind>`, one of the eight kinds of #583. The body
is JSONL (#587 rules: UTF-8, no BOM, LF line ends, no blank line, one JSON
object per line) of records of that kind, at most 1 MiB (`maxBodyBytes`). A
`kill-switch` batch holds exactly one record. The five `x-sceno-*` headers sign
the request as `authority.md` describes. The signed path is the URL path plus
any query string, so a request with a query string is refused as
`unknown-path`.

**Accepted** (`202`, or `200` with `duplicate: true` for a body seen before):

```json
{ "contract": "sceno.intelligence.ingestion/v1", "batchId": "<sha256 of the body>", "kind": "test-events", "state": "validated", "records": 1, "duplicate": false }
```

**Refused**: `{ "contract": "…", "error": "<code>" }`, with extra fields only
where the table says so.

| Status | `error` | When | Client should |
|---|---|---|---|
| 400 | `malformed-request` | A signing header is missing or not in its format, or `Content-Length` is not a decimal length. | Fix the client. |
| 401 | `unauthorized` | Unknown, revoked or non-writer key, expired or future timestamp, body digest mismatch, bad signature. One body for all of them; the log keeps the reason (#582 threat model). | Re-sign once if the clock was off; otherwise stop. |
| 403 | `wrong-scope` | The signature is valid, but the identity may not post this kind. | Stop. |
| 404 | `unknown-path` | Not `/v1/batches/<known kind>`, or a query string. | Fix the client. |
| 405 | `method-not-allowed` | Not `POST`. | Fix the client. |
| 409 | `replayed-nonce` | This key already used this nonce. | Re-sign with a new nonce. If the earlier attempt may have succeeded, the retry answers `duplicate`. |
| 413 | `body-too-large` | Over 1 MiB, by `Content-Length` or while reading. The rest of the body is not read. Method and path are answered first. | Split the batch. |
| 422 | `invalid-batch` | The body is not strict JSONL, is empty, holds secret residue, or a record fails its schema. Extra: `batchId`, `kind`, `state: "rejected"`, `problems`. | Fix the producer. Re-posting the same body answers the same. |
| 422 | `untrusted-decision` | An `admission` or `generation` record does not carry a valid signature of its own reviewer. Extra: `batchId`, `kind`, `problems` (the first bad record). Nothing is stored. | Sign the record again with an active reviewer key. The same body may be accepted later, once its key is registered. |
| 500 | `invalid-configuration` | The key registry or the matrix config is invalid. | Wait for the owner. |
| 503 | `nonce-store-unavailable` | The nonce claim failed. | Retry with a new nonce. |
| 503 | `kill-switch-engaged` | The kill switch is engaged (or its row is missing) and the kind is not `kill-switch`, when read or when the batch row is written. | Wait for the owner to release it. |
| 503 | `store-unavailable` | The key registry, D1 or R2 could not be read or written. | Retry with a new nonce. |

`problems` is a list of at most 50 `{ line, code, path }`. `line` counts from 1
(0 for the whole batch), `code` is a closed code (#587 bounded input,
`secret-residue`, `empty-batch`, `one-record-only` or a #583 record error), and
`path` is a JSON pointer cut at the first segment that is neither an index
into an array of the record nor a property name of the kind's schema. The validator builds some paths
from the record's own keys (an unknown field, a redaction marker in a
structured field, a malformed string); those keys are input text, so the path
stops before them. A `secret-residue` problem has an empty path for the same
reason. No input text is echoed, in the response or in the batch row.

## Signed decisions

The request signature proves who sent a batch, not who decided what is in it.
For `admission` and `generation`, every record's own Ed25519 signature is
also checked (`decisions.ts`, #615) before anything is stored:

| Code | Refused because |
|---|---|
| `principal-role-mismatch` | The producer or the reviewer of an admission holds a key registered under another role, for example a producer that is a reviewer key. Pending records are checked too. |
| `unknown-key` | The signing key is not registered. |
| `key-not-reviewer` | The signing key is not a reviewer's. |
| `revoked-key` | The signing key is revoked. |
| `bad-signature` | The signature does not match the record. |

A `pending-review` record is unsigned and grants nothing.

These are the rules of `verifyAdmission` ([admission.md](admission.md)), with
one difference. A revocation signed by a reviewer key that was itself revoked
since is still accepted, because it only takes rights away and refusing it would
leave the approval standing. An active reviewer key must still send it.

The check uses the key registry as it is when the batch arrives. Records stored
earlier are not checked again when a key is revoked. The local collector does
check each decision on every use ([generation-sync.md](generation-sync.md)).

## Order of work

1. Refuse a wrong method (405) or path (404), as the reference verifier
   orders them. Then read the body under `maxBodyBytes` and stop at the first
   byte over.
2. Load the key registry from `INTEL_KEYS`, at most 60 s old.
3. Verify the request (`verify.ts`): the same checks, order and reasons as
   `verifyIngestionRequest` of #582. The nonce is claimed last, so a refused
   request never uses one.
4. Read the kill switch. Engaged refuses every kind except `kill-switch`.
5. If a batch row with the same body hash and kind exists, answer it again
   (`duplicate: true`) and write nothing.
6. Put the bytes into `INTEL_QUARANTINE` at `batches/<kind>/<batchId>.jsonl`,
   as `application/octet-stream`, with metadata `kind`, `keyId`, `identity`,
   `receivedAt` and `contract`.
7. Parse strictly, check every record for secret residue (#587) and validate
   it (#583).
   A valid `admission` or `generation` batch must also pass the check in
   "Signed decisions". If it does not, step 6 and step 8 are skipped.
8. Insert the batch row, `validated` or `rejected`, once. For every kind but
   `kill-switch` the insert is conditional on the switch being released at
   that moment, so an engage that lands after step 4 still stops the batch
   (503 `kill-switch-engaged`, no row).
9. A validated `kill-switch` batch sets the switch engaged. If the row says
   this engagement has not been alerted yet, the owner is alerted and the row
   is marked, for that engagement only, after the send returns. The reviewer's
   answer carries `ownerAlert`: `sent`, `none` (already sent for this
   engagement), or `pending`: it may not have been sent (the send failed, or
   its record or the state read did), so post again; that is safe and may send
   a second email (at least once).

The API never releases the kill switch, never deletes anything, never moves a
batch out of quarantine and never queues it. Step 6 writes the batch row in
one transaction with its records, lifecycle row and outbox message (#600,
[metadata-outbox.md](metadata-outbox.md)). The Worker entry sends the
message to the queue after the 202 response, through `ctx.waitUntil`, and
the daily run sends what is left (#601, [queue-dlq.md](queue-dlq.md)); #602
handles objects and retention.

## Storage

| Where | What | Written by |
|---|---|---|
| `INTEL_DB.ingestion_nonces` | `(key_id, nonce)` primary key, `expires_at` = timestamp + 330 s. | The claim, as one `INSERT … ON CONFLICT DO NOTHING`. One changed row means `claimed`; none means `seen`. |
| `INTEL_DB.kill_switch` | One row, `id = 1`. It starts engaged (and `alerted`); a missing row counts as engaged. `alerted` says the owner was told of the current engagement; `engagement` counts engagements, so a late mark never covers a newer one. | The API sets `engaged = 1` (clearing `alerted` when it was released) and `alerted = 1` after a send. The owner releases. |
| `INTEL_DB.ingestion_batches` | `(batch_id, kind)` primary key: `state`, `record_count`, `problems`, `key_id`, `identity`, `nonce`, `received_at`, `quarantine_key`. | Insert once; a conflict reads the first row back. |
| `INTEL_QUARANTINE` | The body bytes, content-addressed. | Put once (`head` first). |
| `INTEL_KEYS.ingestion_public_keys` | `key_id`, `identity`, `algorithm`, `public_key`, `status`. | The owner only, in the D1 console. |

**INTEL_KEYS is read-only.** A D1 binding cannot be made read-only (#598). The
Worker reaches the binding only through `readOnlyD1`, which refuses anything
other than one statement starting with `SELECT`, with no `;` and no comment.
The statement it returns is a frozen wrapper with `bind`, `first` and `all`
(and a `run` that refuses), never the runtime one: workerd's prepared
statement has public, writable `statement` and `dbSession` fields, so its
holder could change the SQL or reach the session's `exec` (#601 review,
R10-STMT-1).
`Env` declares the binding as `KeysBinding`, a type with no methods that only
`readOnlyD1` accepts, so `tsc` (in `npm run check`) refuses any direct use of it
under any name, as long as the value is not widened; the static check refuses
`any` and identifiers written with Unicode escapes in `src/`; the test file holds two `@ts-expect-error` uses that keep
this true. The tests also check that:
- `INTEL_KEYS` is named in `src/` (recursively, string literals included, so
  `env['INTEL_KEYS']` counts) only in the `Env` type, in the one
  `readOnlyD1(env.INTEL_KEYS)` call, and in the guard's error message;
- `env` appears only as an `env: Env` parameter, a static `env.NAME` read, or
  an argument to `registryFor`, `depsFor` or `alertOwner`, so it cannot be
  aliased, spread, copied, passed elsewhere or read by a computed name
  (`test/binding-check.ts`, which strips comments with the TypeScript printer
  so a string like `'a//'` cannot hide code, tested on the real sources and on
  fourteen bypasses);
- every file under `src/` is a `.ts` source, so nothing bundled escapes the
  scan;
- the registry cache keeps only the read-only view, never the raw binding;
- only the registry `SELECT` reaches the emulated key database;
- no source names `INTEL_OBJECTS`, `INTEL_QUEUE` or `INTEL_DLQ_METRICS`.

**Idempotency.** The batch id is the SHA-256 of the body. Posting the same body
again, with a new nonce, answers the first row with `duplicate: true` and writes
nothing new. For a validated `kill-switch` batch, a repeat engages the switch
again without alerting a second time, so a retry after a failed engage can't be
answered as done while the switch is still released.

**The owner alert is sent at least once per engagement.** `alerted` is cleared
when the switch goes from released to engaged and set only after a send
returns. A request that stops anywhere after the engage (the store errors
after committing, the send fails, the alert is not configured, the client
disconnects) leaves it pending, and the next kill-switch post sends it. Two
concurrent posts may both send. A repeat after the alert was sent does not.
The reviewer's answer says `ownerAlert: "pending"` while it is not sent, so the
reviewer knows to post again. (A retry from the daily cron would also fit,
once the owner decides on the cron's kill-switch exemption.)

## Owner alert

The alert carries codes and counts only. It is sent through
`INTEL_OWNER_ALERT` (`send_email`, with the recipient fixed by the binding),
from `INTEL_ALERT_FROM` to `INTEL_ALERT_TO`. Those two addresses are
configuration set at provisioning and are not in the repository or the plan
yet. Until the binding and both addresses exist, the alert is logged as
`owner-alert-not-configured` and left pending in the kill-switch row, never
faked. **For #598:** the plan
should name the two variables.

## Failure handling

- Every store error answers 503 and leaves no batch row without its bytes. The
  quarantine put comes first, then the row.
- A crash between the put and the row leaves one quarantine object with no row.
  The next post of the same body writes the row. Without a repost, the object
  stays until #602's retention report finds it.
- A crash after the nonce claim uses up that nonce only. The client re-signs.
- An invalid registry gives `invalid-configuration` on every request until the
  owner fixes it, the reviewer's kill-switch request included. A registry load
  failure is not cached. `keys-schema.sql` carries the registry rules as
  CHECKs and triggers (text only, no NUL, key id pattern and length, base64url
  public key of 43 characters with a canonical last character, at most 64 rows,
  at most 2 active keys per identity), and the revocation rules (only `status`
  changes, and only to `revoked`; no row is deleted; an insert that reuses a key
  id or public key is refused before conflict resolution, so `INSERT OR
  REPLACE` cannot remove a revoked row). Every row these rules accept imports
  (Ed25519 raw import does not validate the point). In a rotation,
  revoke the old key before adding a third. The 64-row cap is for the table's
  lifetime, revoked rows included; when it is reached, the owner runs the
  reviewed `intelligence-worker/keys-prune.sql`, remote only (a remote
  `d1 execute --file` rolls back on failure; `--local` and the sqlite CLI do
  not). It first records each revoked key id and public key in
  `revoked_key_tombstones` (never replaced, changed or deleted, outside the
  cap), which
  the insert trigger also checks, so a pruned key never comes back; then it
  deletes revoked rows and recreates the no-delete trigger. A test checks that
  the whole schema is identical afterwards, that a pruned id or key is refused,
  and that the cap holds again. Any change to a trigger on this table is
  owner-only and is always a reviewed SQL file like that one. Apply the file with
  `wrangler d1 execute sceno-intel-keys --remote --file
  intelligence-worker/keys-schema.sql`: the trigger bodies need a client that
  sends `BEGIN … END` whole, which the dashboard console was not checked for.

## Rollback

The PR adds only new files, plus four edits: the `ci.yml` step, the
`package.json` scripts, the resource-plan guard (which now allows exactly the
three lines that name `intelligence-worker`) and the plan wording.
Reverting the PR removes all of it. Nothing is deployed, so nothing needs to
be undone in an account. If the Worker is ever deployed, roll back with
Wrangler on the deployed version only. The migration creates tables only and
seeds the switch as engaged, so it is safe to leave in place.

## Tests and evidence

`npm run test:intelligence-worker` (28 tests, Node 22, no network):
- **`verify.test.ts`**
  - All 33 cases of `fixtures/int-02/ingestion.json` give the same decision
    from the WebCrypto port as from `verifyIngestionRequest` of #582, and the
    fixture's expected answer.
  - The nonce is claimed once and last.
  - A claim answer other than `claimed` or `seen` fails closed.
  - Malformed registries are refused.
  - base64url decoding is strict.
- **`ingest.test.ts`**, on D1 emulated with `node:sqlite` running the real
  migration SQL, and R2 emulated in memory:
  - acceptance;
  - idempotent repeats;
  - replay, and two concurrent copies (one accepted, one 409);
  - the generic 401;
  - scope, method, path and size refusals: a declared `Content-Length` over the
    limit (the body is never read), a malformed `Content-Length`, a streamed
    body cut off at the limit, and 405/404 before 413;
  - rejected batches with codes only, and problem paths cut before invented
    key names, digits and slashes included;
  - the key table's CHECKs and triggers;
  - secret residue not echoed;
  - the kill switch: starts engaged (a reviewer engage is recorded, the row is
    unchanged, no alert); read only after verification; an engage between the
    read and the write still stops the batch; a failed engage alerts on the
    retry; a re-engage after release alerts again; an engage that committed
    before a store error, a failed send and an unconfigured alert all leave the
    alert pending for the next post; malformed engage requests refused;
  - key revocation honoured within 60 s;
  - D1, R2 and key-store outages, an unreadable switch, and a failed batch
    insert after the quarantine put;
  - the read-only guard and the static binding checks, with the bypasses they
    must catch;
  - the owner alert body (codes and counts only) and its not-configured skip;
  - the Worker entry.

Mutation checks run during development:
- A `DELETE` through `env.INTEL_KEYS` outside `readOnlyD1` fails the static
  test.
- Changing the nonce insert to `DO UPDATE` fails the replay test.
- Alerting on `!duplicate` instead of on a changed switch fails 3 tests.
- Alerting only when this request changed the switch, or marking the alert
  before sending it, fails the lost-alert test.
- Keeping digit segments outside arrays fails the path test.
- Dropping the 64-row trigger or the NUL check fails the key-table test.
- Letting `env` appear in any form fails the static test.
- Answering `none` before the state read, dropping the escape or `any`
  check, a prune script that drops any other trigger, or one that skips the
  tombstones, each fails a test.
- Marking an alert without its engagement, allowing reactivation, allowing a
  reused key, or stripping comments with a regular expression each fails a
  test. Declaring `INTEL_KEYS` as a plain D1 database fails `tsc`.
- Echoing the validator's raw paths fails the path test.
- An unconditional batch insert fails the late-engage test.
- `readOnlyD1(env['INTEL_KEYS'])` fails the static test.
- Dropping the declared `Content-Length` check fails the size test.

## Limitations

- **Bundling.** `schemas.mjs`, `authority.mjs` and `redact.mjs` read files with
  `node:fs`. The Worker imports `schemas.mjs`, `bounded-input.mjs` and
  `redact.mjs`, and the tests run them under Node. A Worker bundle will need
  those reads replaced by JSON imports first. No build is authorized now, so
  this is left for the deploy step, with the owner.
- **Emulation, not workerd.** D1 is `node:sqlite` (the same SQLite engine), and
  R2 is a map. Real D1 latency, size limits and transaction behaviour are not
  exercised.
- **Access.** Cloudflare Access is the outer layer (#598) and is not checked
  here. The signed request is checked on every call either way.
- **Clock.** The Worker's clock is trusted for the replay window.
- **Static check.** It is a name-based scan. It limits how `env` may appear,
  so computed names, aliases and copies fail, but it does not see the bindings
  reached under another name (a renamed `fetch` parameter, `arguments`, the
  `cloudflare:workers` env) or a local function shadowing `readOnlyD1` or the
  three listed callers. The `KeysBinding` type covers those at compile time
  unless the code casts it away; `readOnlyD1` and review are the last layers.
- **Paths outside the prefix.** `index.ts` answers 404 for any path outside
  `/v1/batches/` before looking at the method.
- **No `nonce` cleanup here.** Expired nonce rows are deleted by the daily
  cron (`scheduled` in `index.ts`, #600), not by the API.
