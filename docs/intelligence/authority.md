# Authority matrix and ingestion authentication (SCENO-INT-02, #582)

How to read the matrix, how to call the decision function, and the exact
interface the ingestion API (#599) implements. The threats behind each rule
are in [threat-model.md](threat-model.md).

- Matrix: `docs/intelligence/authority-matrix.json`
- Schemas:
  - `schemas/intelligence/authority-matrix.schema.json` (`https://scenographist.invalid/intelligence/authority-matrix-v1`)
  - `schemas/intelligence/authority-request.schema.json` (`https://scenographist.invalid/intelligence/authority-request-v1`), the input of `authorize`
  - `schemas/intelligence/ingestion-public-keys.schema.json` (`https://scenographist.invalid/intelligence/ingestion-public-keys-v1`), the public key registry
- Code: `scripts/intelligence/authority.mjs` (node: built-ins only)
- Tests: `node --test scripts/intelligence/authority.test.mjs`

## The matrix

| Section | Content |
|---|---|
| `identities` | `producer`, `collector`, `reviewer`, `local-agent` (machines) and `owner` (a person): trust level, credential class, where it runs. |
| `resources`, `actions` | Closed lists. The code holds the same lists; the lint fails if they differ. |
| `conditions` | Named checks an allow rule can require. Implemented in code. |
| `rules` | Allow rules `R-xx`: one identity, actions, resources, conditions, threats. |
| `prohibitions` | Deny rules `P-xx`. Checked before rules; a match denies whatever the rules say. |
| `gpuBudget` | Declared GPU limits: 600 s per request, 3600 s per 86400 s window. |
| `threats`, `invariants` | `T-xx` and `I-xx`, as in the threat model. |
| `ingestion` | Who may post which kinds, the signature scheme, the replay rule and the response for each rejection. |

Default deny. A request is allowed only when no prohibition matches and at
least one rule for that identity, action and resource has all its conditions
true.

### Changing the matrix

Only the owner changes the matrix, through a reviewed pull request (rule
R-16). The pull request must keep `lintMatrix` passing and the tests green. A
new identity, resource, action or condition is also a code change in
`authority.mjs`, with fixtures. Bump `matrixVersion` on every change; a change
to the schema's shape needs a new schema major.

## `authorize(input, matrix?)`

```js
import { authorize } from './scripts/intelligence/authority.mjs';
authorize({ identity: 'local-agent', action: 'read', resource: 'local-install', context: { ... } });
// -> { allow: true, rule: 'R-12' }
// -> { allow: false, reason: 'condition-failed', rule: 'R-12', condition: 'item-not-revoked' }
// -> { allow: false, reason: 'prohibited', prohibition: 'P-01', when: 'item-tagged-customer-data' }
```

Pure and deterministic. It never throws. `matrix` defaults to the committed
file, parsed once and frozen.

Deny reasons, in the order they are checked:

| Reason | When |
|---|---|
| `invalid-matrix` | The matrix fails its schema or `lintMatrix`. Everything is denied. |
| `malformed-input` | The input does not match `authority-request.schema.json`. Unknown context fields included. |
| `unknown-identity`, `unknown-action`, `unknown-resource` | A name the matrix does not declare. |
| `prohibited` | A prohibition matched. `prohibition` and `when` say which. |
| `no-matching-rule` | Default deny: no rule for this identity, action and resource. |
| `condition-failed` | A rule matched but a condition was false. `rule` and `condition` name the first failure. |

Context fields (all optional; a rule that needs one fails without it):

| Field | Used by |
|---|---|
| `item.{id, kind, digest, producedBy, state, revoked, revocationEpoch, tags, executable}` | Most conditions. `tags` is required when `item` is given. `digest` is `sha256:<64 hex>`. P-03 and P-04 treat an item whose `executable` is missing (or no item at all) as executable, so install, execute and local-agent reads need `executable: false`. |
| `receipt.{signer, subjectDigest}` | `receipt-bound`, `reviewer-signed`. `signer`, like `item.producedBy`, must be one of the five identity names exactly; any other name (`Reviewer`, `nobody`) gives `malformed-input`. |
| `target.{root, path}` | `path-within-quarantine`. A path segment that ends with a dot (`.`, `..`, `...`, `name.`) is refused, because Windows strips trailing dots and the collector's OS is not fixed. |
| `kind` | `kind-in-scope` |
| `gpu.{requestedSeconds, usedSeconds}` | `within-gpu-budget` |
| `killSwitch.engaged` | `kill-switch-released`, P-05. Missing counts as engaged. P-05 does not apply to a `post` on `ingestion-endpoint` with `kind: kill-switch`: that request only engages, so it is allowed while the switch is engaged (A-146, A-147); `kind` exempts nothing else (A-151, A-152). |
| `instructionOrigin` | P-02: `collected-content` denies every action but `read`. |
| `actor.interactive` | `human-interactive` |
| `revocationEpoch` | `item-not-revoked`: the current epoch. |
| `handling.{storage, redaction}` | `in-memory-before-redaction` (`memory`, `pending`), `redaction-applied` (`applied`), P-06 (`pending` denies upload, write, post, install, egress, sign, approve, change and revoke, for every identity), P-07 (`pending` denies read to every identity but the collector, on every resource). Both fields are required when `handling` is given. Refs #587 for the redaction step. |

## `lintMatrix(matrix)`

Returns `{ ok, violations: [{ invariant, message }] }`. `invariant` is
`SCHEMA` when the matrix does not match its schema, otherwise one of I-01 to
I-11. Run it on any proposed matrix before use.

The lint judges the sensitive resources by resource, not by verb. For
`ingestion-endpoint`, `quarantine`, `local-install`, `admission-decision`,
`generation`, `unredacted-input` (I-11: collector `read` in memory only) and
`public-key-registry` (I-06: owner `write` and `revoke` with
`human-interactive` only) it holds a whitelist of (identity, action, required
conditions). A rule granting any other action on one of them, by any
identity, fails the lint, so a new verb (`write` or `upload` instead of
`post`) cannot bypass a check. `kill-switch`, `dlq`, `gpu-budget`,
`provisioning`, `spending`, `authority-matrix` and `public-key-registry` are
checked the same way (I-06), and `metadata-store`, `object-store` and `queue` allow only `read`
(I-09).

## Ingestion interface for #599

This section is the contract. #599 implements it in the Worker; the collector
(#595) and reviewer (#615) implement the client side.

### Endpoint and scope

`POST /v1/batches/<kind>`, where `<kind>` is one of `test-events`,
`browser-receipt`, `manifest`, `domain-receipt`, `repair`, `admission`,
`generation`, `kill-switch` (the record kinds of #583). The path is matched
exactly: no query string, no trailing slash, no encoding.

| Identity | May post | Never posts |
|---|---|---|
| `collector` | `test-events`, `browser-receipt`, `manifest`, `domain-receipt`, `repair` | `admission`, `generation`, `kill-switch` |
| `reviewer` | `admission`, `generation`, `kill-switch` | all evidence kinds |
| `producer`, `local-agent`, `owner` | nothing | everything |

No CI job posts. CI jobs upload artifacts; the collector pulls them.

The body is at most 1 048 576 bytes. After authentication, #599 must still
validate every record in the body against the schema of `<kind>` (#583) and
check that the records are of that kind.

### The kill switch request

`POST /v1/batches/kill-switch` is how the reviewer engages the kill switch
(rule R-11). It is signed with `sceno-ed25519-v1` like every other kind and
verified by the same `verifyIngestionRequest` (N-36; a collector key gets
`wrong-scope`, N-37). The body is one
`sceno.intelligence.kill-switch/v1` record
(`schemas/intelligence/kill-switch.v1.schema.json`): `action` is always
`engage`, `reasonCode` comes from a closed list, and there is no free text.
No request of any kind can release the switch; the owner releases it after an
interactive Access sign-in (R-15).

The Worker (#599) handles the switch in this order:

1. `verifyIngestionRequest` runs first, with no D1 read of the switch, so
   unauthenticated traffic causes no switch read.
2. A `kill-switch` request that is allowed is accepted whatever the switch
   state: engaging an engaged switch changes nothing (idempotent) and is
   always safe. The Worker then alerts the owner (`INTEL_OWNER_ALERT`, see
   [resource-plan.md](resource-plan.md)).
3. Every other allowed request reads the switch next, before anything is
   written, and is refused while it is engaged. The nonce it carried is
   already claimed, so the client re-signs once the switch is released.

`authorize` agrees: P-05 exempts only a `post` of kind `kill-switch` on the
ingestion endpoint, and `kind-in-scope` keeps that kind to the reviewer.

### Headers

| Header | Value |
|---|---|
| `x-sceno-key-id` | Key id, `^[a-z][a-z0-9-]{2,63}$`. Names one key in the registry. |
| `x-sceno-timestamp` | Unix seconds, decimal. |
| `x-sceno-nonce` | 22 to 64 characters of base64url (at least 128 random bits). New for every request. |
| `x-sceno-content-sha256` | Lower-case hex SHA-256 of the body bytes. |
| `x-sceno-signature` | base64url (no padding) of the 64-byte Ed25519 signature. |

Header names are lower case.

### Canonical request

The signature is over the UTF-8 bytes of these seven lines joined by `\n`, no
trailing newline:

```
sceno-ed25519-v1
POST
/v1/batches/test-events
<sha256 hex of the body>
<timestamp>
<nonce>
<key id>
```

`canonicalIngestionString()` builds it; `signIngestionRequest()` builds a
whole signed request.

### Public key registry

An array of `{ keyId, identity, algorithm: "Ed25519", publicKey, status }`.
`publicKey` is the base64url of the 32-byte raw key (the JWK `x`). `status`
is `active` or `revoked`. A key id is never reused. The registry holds no
private key.

It is stored in the D1 table `ingestion_public_keys` of its own database,
`sceno-intel-keys` (`publicKeyRegistry` in
[resource-plan.json](resource-plan.json)), one row per key. The matrix
resource is `public-key-registry`: only the owner adds (`write`) or revokes
key rows (R-19, `human-interactive`). No machine identity holds a rule on it
(A-138 to A-145), and the lint fails a matrix that grants one, or drops the
owner's `write` or `revoke` (I-06, M-94 to M-100, M-103).

What is enforced where: the matrix gives no machine identity a write rule on
`public-key-registry` (lint I-06), which is policy. A D1 binding covers the
whole database and cannot be made read-only, so the registry has a database
of its own, `sceno-intel-keys`, bound by the Worker only as `INTEL_KEYS` and
declared read-only: the Worker runs only `SELECT` through it, and #599 owns a
static test that fails on any other statement through `INTEL_KEYS`. The
Worker's read-write binding `INTEL_DB` reaches `sceno-intel-metadata` only,
so a bug or an injection in the batch write path cannot touch keys. The
residual risk is a Worker code bug that writes through `INTEL_KEYS`; #599's
static test and code review cover it. The owner writes key rows
interactively, in the D1 console after a dashboard sign-in.

The ingestion Worker reads the
table and may cache it per isolate for at most
`keyManagement.maxRegistryCacheSeconds` (60) seconds.

In a Worker:

```js
const key = await crypto.subtle.importKey('raw', base64urlDecode(entry.publicKey), { name: 'Ed25519' }, false, ['verify']);
const ok = await crypto.subtle.verify({ name: 'Ed25519' }, key, base64urlDecode(signature), new TextEncoder().encode(canonical));
```

The test checks this with WebCrypto in Node.

### Checks and responses

`verifyIngestionRequest({ request, now, claimNonce, matrix, publicKeys })`
is async: it returns a promise of `{ allow, reason, status }` and never
rejects. It runs these checks in this order. `request` is
`{ method, path, headers, body }` with `body` a string or bytes; `now` is
Unix seconds; `claimNonce(keyId, nonce, expiresAt)` claims the nonce for
that key id and gives `'claimed'` (new) or `'seen'` (already claimed),
either directly or as a promise (a D1 insert is fine).

| Order | Reason | Status | Client should |
|---|---|---|---|
| 1 | `invalid-configuration` (bad matrix, registry, `now` or `claimNonce` not a function; also a registry with a duplicate key id, a public key listed under more than one key id, or more than `maxActiveKeysPerIdentity` (2) active keys for one identity) | 500 | Not retry until fixed |
| 2 | `malformed-request` (request shape; the auth headers are checked after step 5) | 400 | Fix the client |
| 3 | `method-not-allowed` | 405 | Fix the client |
| 4 | `unknown-path` | 404 | Fix the client |
| 5 | `body-too-large` | 413 | Split the batch |
| 6 | `unknown-key` | 401 | Not retry |
| 7 | `revoked-key` | 401 | Not retry; use the new key |
| 8 | `identity-not-ingestion-writer` | 403 | Not retry |
| 9 | `expired` (timestamp older than now − 300) | 401 | Re-sign with a new timestamp and nonce |
| 10 | `future-dated` (timestamp later than now + 30) | 401 | Fix the clock, re-sign |
| 11 | `body-digest-mismatch` | 400 | Re-sign |
| 12 | `bad-signature` | 401 | Not retry |
| 13 | `wrong-scope` (kind not allowed for that identity) | 403 | Not retry |
| 14 | `nonce-store-unavailable` (`claimNonce` threw, rejected, or gave anything but `'claimed'` or `'seen'`) | 503 | Retry the same request later, inside the window |
| 15 | `replayed-nonce` (`claimNonce` gave `'seen'`) | 409 | Not retry |
| — | `accepted` | 202 | — |

The response body is `{ "error": "<reason>" }` and nothing else
(`ingestionResponse()`).

The detailed reasons are for logs. The HTTP layer should return one generic
401 (same body) for `unknown-key`, `revoked-key`, `expired`, `future-dated`,
`bad-signature` and similar authentication failures, and keep the detail in
logs: otherwise a forger can learn, before any signature is checked, which
key ids exist and which are revoked. Key ids are not secret, so this is
defence in depth.

`claimNonce` is awaited exactly once, as the last step, only after every
other check, the signature and scope included, has passed. A rejected
request never consumes a nonce, and unauthenticated traffic cannot fill the
store. The store MUST check and record `(keyId, nonce)` in one atomic step
(for example an insert on a D1 unique key on `(keyId, nonce)`, `'seen'` when
the insert conflicts), so of two copies of one request verified together
exactly one is accepted. A separate read then write is not allowed.

`expiresAt` is `timestamp + 300 + 30` (window plus skew): after it, the same
request is `expired`, so the store may delete the entry then. It is at most
`nonceRetentionSeconds` (330) after the timestamp, as lint I-09 requires.

On `accepted` the result also has `identity`, `keyId`, `kind` and
`nonceExpiresAt` (the `expiresAt` passed to `claimNonce`). Before acting on
the batch, #599 must still validate the body against the schema of `kind`.

### Rotation and revocation

- Rotation: the owner adds the new key id as `active`; the client switches;
  the owner sets the old key id to `revoked`. At most two active keys per identity, only during
  rotation. The verifier enforces the limit: a registry with more is
  `invalid-configuration` (N-34; two are accepted, N-35).
- One key pair per key id. A public key listed under two key ids, of the
  same or different identities, is `invalid-configuration` (N-33), so one
  private key can never act as two identities.
- Revocation: the owner sets `status: revoked` on the key row. Because the
  Worker may cache the registry for up to 60 seconds, a revoked key is
  refused within 60 seconds of the change, not at once. Batches already
  accepted under that key are not removed by this; #600 and #615 decide
  whether to re-review them.

## Failure handling

Every function here fails closed with a named reason and never throws. An
invalid matrix denies everything. See [threat-model.md](threat-model.md#failure-handling).

## Limitations

- Nothing calls these functions yet. #595, #599, #604, #615 and #616 must.
- The context is supplied by the caller; `authorize` cannot check that it is
  true.
- Key custody, the Access outer layer and GitHub token scopes are `unknown`.

## Rollback

Revert the pull request. Nothing outside the repository changes.
