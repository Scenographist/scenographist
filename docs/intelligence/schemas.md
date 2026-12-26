# Closed record schemas (SCENO-INT-03, #583)

The shared interfaces of the intelligence records. Later issues write and read
these records; they code against this document, the schema files and
`scripts/intelligence/schemas.mjs`.

- Schemas: `schemas/intelligence/<kind>.v1.schema.json`, JSON Schema draft
  2020-12, enforced by the in-repo `scripts/intelligence/json-schema.mjs`.
- Code: `scripts/intelligence/schemas.mjs` (node: built-ins only).
- Fixtures: `scripts/intelligence/fixtures/int-03/<kind>/`, one JSON file per
  case, and `expectations.json` with the exact error codes of each malformed
  file.
- Tests: `node --test scripts/intelligence/schemas.test.mjs`.
- Baseline: `9f0cde63ad632c58d2c03a0cfa8896b4de8438ce`. Stacked on SCENO-INT-02
  (#582); the roles come from `docs/intelligence/authority-matrix.json`.

| Kind | Schema file | `schema` value | Written by |
|---|---|---|---|
| `test-events` | `test-events.v1.schema.json` | `sceno.intelligence.test-events/v1` | #584 |
| `browser-receipt` | `browser-receipt.v1.schema.json` | `sceno.intelligence.browser-receipt/v1` | #585 |
| `manifest` | `manifest.v1.schema.json` | `sceno.intelligence.manifest/v1` | #586 |
| `domain-receipt` | `domain-receipt.v1.schema.json` | `sceno.intelligence.domain-receipt/v1` | #589 to #594 |
| `repair` | `repair.v1.schema.json` | `sceno.intelligence.repair/v1` | #605 |
| `admission` | `admission.v1.schema.json` | `sceno.intelligence.admission/v1` | #615 |
| `generation` | `generation.v1.schema.json` | `sceno.intelligence.generation/v1` | #604 |
| `kill-switch` | `kill-switch.v1.schema.json` | `sceno.intelligence.kill-switch/v1` | #615 (sent), #599 (handled) |

The kinds are the ingestion kinds of the authority matrix. The issue calls the
test-events kind "event": one `test-events` document holds the events of one
suite and run.

Each schema's `$id` is `https://scenographist.invalid/intelligence/<kind>-v1`.

## The interface

```js
import { validate, assertValidRecord, KINDS } from './scripts/intelligence/schemas.mjs';

validate('manifest', doc, { expectedDigest });   // -> [] or [{ code, path, message }, ...]
verifyManifest(doc, expectedDigest);             // the same, but the digest is required
assertValidRecord('test-events', doc);           // returns doc, or throws RecordError (.errors)
```

| Export | What |
|---|---|
| `validate(kind, document, options?)` | Schema, then semantic rules. Returns errors sorted by path, then code. One entry per code and path. `[]` means valid. Never throws for a bad document. |
| `verifyManifest(manifest, expectedDigest)` | For the manifest verifier: `validate('manifest', …, { expectedDigest })` with the digest required. A missing or malformed digest throws a `TypeError`, so the digest check cannot be skipped by forgetting the option. |
| `assertValidRecord(kind, document, options?)` | For writers: returns the document or throws `RecordError` (`code: 'INVALID_RECORD'`, `errors`). |
| `KINDS`, `SCHEMA_NAMES`, `SCHEMA_IDS`, `SCHEMA_PATHS` | The kinds and, per kind, the `schema` value, the `$id` and the file. |
| `ERROR_CODES` | Every error code with its meaning. |
| `REDACTION_MARKER`, `FREE_TEXT_FIELDS` | The #587 marker `[REDACTED:<kind>]`, and per kind the only fields that may hold it (below). |
| `UNITS` | Units per quantity kind (domain receipts). |
| `ADMISSION_TRANSITIONS` | The admission state machine. |
| `loadSchema(kind)` | The parsed schema, checked closed by `checkSchema`. |
| `kindOf(document)` | The kind a document claims by its `schema` value (any version), or `null`. |
| `canonicalJson(value)` | Canonical JSON text (below). Throws on a non-JSON value, including a sparse array, an array with other properties, or an array that is not a plain `Array`. |
| `recordDigest(value)` | SHA-256 hex of `canonicalJson(value)`. |
| `manifestDigest(manifest)` | Same as `recordDigest`; the manifest digest. |
| `unsignedDigest(document)` | `recordDigest` of the document without its `signature` property. What an admission or generation signature covers. |
| `assertionId(suite, file, titlePath, occurrence?)` | Test event id. Like `repairId` and `admissionId`, throws a `TypeError` if a part is not a well-formed string. |
| `repairId({ fingerprint, beforeSha, testedSha, patchSha256 })` | Repair id. |
| `admissionId({ repository, testedSha, subject, producer })` | Admission id. |

`options` are trusted inputs of the caller:

| Option | Kind | Effect |
|---|---|---|
| `expectedDigest` | `manifest` | 64 hex from trusted metadata. `DIGEST_MISMATCH` unless `manifestDigest(doc)` equals it. |
| `predecessor` | `generation` | The predecessor generation document. Checks its digest, number, epoch, repository and time. |

A bad option (unknown name, wrong kind, malformed digest, invalid predecessor)
throws a `TypeError`: it is a caller error, not a document error.

`validate` is stable. New error codes and new kinds may be added. A code is
never renamed or given another meaning.

## Common rules

**Envelope.** Every record has `schema` (the constant of its kind and version),
`repository` (`owner/name`) and `testedSha` (40 lowercase hex). The one
exception is the control kind `kill-switch` (`CONTROL_KINDS`): a request to
engage the kill switch is about no revision, so it has `schema` and no
`repository`, `testedSha` or `run`. All records
except the manifest have `run`: `{ id: "<digits>", attempt: >= 1, job }` for a
CI run, `null` for a local run. The manifest binds its run in `workflow`
instead. `admission` and `generation` are written by the reviewer on a trusted
machine, so their `run` is always `null`.

**Closed.** Every object sets `additionalProperties: false`. Every field is
required; a value that may be absent is `null`, never missing. The only
optional fields are the `file`, `id`, `line` and `reason` of a `check.problems`
entry, as the e2e and Vitest adapters emit them. Every string and array has a
maximum length. Ids, digests and revisions are lowercase hex with fixed
patterns. Statuses are enums.

**Strings.** Every string and every property name is well-formed Unicode:
no lone UTF-16 surrogate. A lone surrogate has no UTF-8 form. UTF-8 encoding
would turn it into U+FFFD, so two different titles would share one id, and
`canonicalJson` refuses it, so the record would have no digest. `validate`
reports it as `MALFORMED_STRING`. This holds for every kind, so any record
that validates has a `recordDigest`.

**Arrays and objects.** A Proxy, or a value with a getter or setter, a
non-enumerable property or a symbol key among its own properties, is never
JSON: it could show the validator one value and the digest
another, or grow while it is walked. An array is JSON only when it is a plain
`Array` (its prototype is `Array.prototype`, so no subclass or swapped
prototype supplies its own `map` or `Symbol.species`) and its own properties are exactly its indexes 0 to
`length - 1`. A sparse array (`new Array(1)`, `[, 'x']`, or an
empty array whose `length` was set to 1e9) and an array with any other
property (`list.foo = NaN`) are `WRONG_TYPE` once, at the array itself, and
are not walked, so the cost follows the data present, not `length`.
`canonicalJson` refuses both rather than dropping anything, so such an array
never digests like another record.

**Parsed input.** `validate` takes an already-parsed JSON value and never
parses text. A string (JSON text or not), a `Buffer` or any other non-plain
object is `WRONG_TYPE`. Callers parse with `parseJsonl` of #587
(`scripts/intelligence/bounded-input.mjs`), which bounds the input and redacts
it, and pass each parsed value to `validate`.

**Redaction markers.** #587 replaces a secret with the literal marker
`[REDACTED:<kind>]`, kind matching `[a-z0-9-]{1,32}` (`REDACTION_MARKER`).

- Free-text fields (`FREE_TEXT_FIELDS`) accept a value that is or contains
  whole markers. In v1 the only free-text field is a test title,
  `test-events` `/events/*/titlePath/*`. The other six kinds have no free
  text: every string is an id, digest, revision, path, name, label, run id,
  repository, enum or time. Problem entries carry codes, not messages. A
  `[REDACTED:` in a free-text field that is not a whole marker is
  `MALFORMED_REDACTION`. Each occurrence is judged where it stands in the
  stored string, so `[REDAC[REDACTED:x]TED:y]` (one whole marker) is
  accepted.
- Every other string is structured. Any value containing `[REDACTED:` there is
  `REDACTED_STRUCTURED_FIELD`, whatever the field's pattern says, so a
  redacted id, digest or path is never matched or joined: the record is
  quarantined. Property names are fixed by the closed schemas, so a marker in
  one is `UNKNOWN_FIELD`.
- A title's event id is the digest of the title as stored, so the writer
  computes `assertionId` after #587 has redacted the title.
- Redaction counts stay in #587's sidecar. No record has a redaction count
  field; adding one is a new schema version.

The test derives the strings whose schema pattern admits a marker and checks
that they are exactly `FREE_TEXT_FIELDS`, then puts a marker in every string
of every golden.

**Numbers.** Counts are safe integers `>= 0`. Durations are integer
milliseconds or `null`; `null` means not measured, never `0`. Domain
measurement values are finite numbers.

**Times.** RFC 3339 in UTC only: `YYYY-MM-DDTHH:MM:SS[.fff]Z`, upper-case `T`
and `Z`, at most three fraction digits, no leap second. Times are inputs:
nothing here reads a clock.

**Canonical JSON and digests.** Object keys sorted by code point at every
depth, no whitespace, strings escaped as `JSON.stringify` does. For documents
whose numbers are integers (every manifest) this is byte-identical to Python's
`json.dumps(v, sort_keys=True, separators=(',', ':'), ensure_ascii=False)`; the
test checks both against known values. A record's identity is
`recordDigest(record)`. Digests are never stored inside the record they cover.

**Unknown schema version.** A document whose `schema` is not exactly the
constant of a known version of the requested kind gets one error, `UNKNOWN_SCHEMA_VERSION`, and no
other check runs. That includes an unknown version of the same kind and a
document of another kind.

## Error codes

Structural errors come from the schema. Semantic rules run only when there is
no structural error, so a document gets either kind of error, not both.

| Code | Phase | When |
|---|---|---|
| `UNKNOWN_KIND` | envelope | The kind is not one of `KINDS`. |
| `UNKNOWN_SCHEMA_VERSION` | envelope | `schema` names no known version of this kind. |
| `UNKNOWN_FIELD` | schema | An object has an undeclared property. The name is shown only if it is a plain identifier. |
| `MISSING_FIELD` | schema | A required property is absent. |
| `WRONG_TYPE` | schema | Wrong JSON type, or not a JSON value (including a sparse array, an array with other properties, or an array that is not a plain `Array`, reported at the array). |
| `INVALID_VALUE` | schema | A const, enum, pattern, length, range or size rule fails. |
| `NON_FINITE_NUMBER` | schema | NaN or an infinity. JSON text `1e999` parses to Infinity. |
| `MALFORMED_STRING` | schema | A string or property name has a lone UTF-16 surrogate. JSON text `"\ud800"` parses to one. A bad property name is reported at its object. |
| `REDACTED_STRUCTURED_FIELD` | schema | A string outside `FREE_TEXT_FIELDS` holds `[REDACTED:` (an id, digest, revision, path, name, run id, repository, enum or time). Reported instead of the pattern or enum error at that path. The record is quarantined. |
| `MALFORMED_REDACTION` | schema | A free-text field holds `[REDACTED:` that is not a whole marker `[REDACTED:<kind>]`, kind `[a-z0-9-]{1,32}`. |
| `TIME_NOT_UTC` | schema | A time with an offset or a lower-case `z`. |
| `INVALID_TIME` | schema, semantic | A time not in the allowed form, or not a real calendar time. |
| `TIME_ORDER` | semantic | Admission transitions go back in time, or a generation is older than its predecessor. |
| `DUPLICATE_ID` | semantic | A unique id, path, name or commit appears twice. |
| `CONFLICTING_ID` | semantic | In a repair, one assertion is both passed and failed, or one receipt digest is both failure and regression evidence. |
| `ID_DIGEST_MISMATCH` | semantic | An id is not the digest of the fields that define it. |
| `UNSORTED` | semantic | A list that must be sorted is not. |
| `DANGLING_REFERENCE` | semantic | A test event names a file that is not in `files`. |
| `OCCURRENCE_GAP` | semantic | Occurrences of one title path in one file are not exactly 1..n. |
| `COUNT_MISMATCH` | semantic | A count is not the tally of what the document lists. |
| `CHECK_MISMATCH` | semantic | `check.ok` is not exactly "no problems". |
| `OUTCOME_MISMATCH` | semantic | An outcome or status contradicts what it summarises. |
| `NOT_PLANNED` | semantic | A completed browser test id is not planned. |
| `SLOT_OUT_OF_RANGE` | semantic | A shard slot is above its total. |
| `CASE_COLLISION` | semantic | Two manifest paths differ only in case, or a root member is `manifest.json` in another case (`MANIFEST.json`). |
| `SIZE_LIMIT` | semantic | Manifest members add up to more than 2 GiB. |
| `DIGEST_MISMATCH` | semantic | A digest does not match the document it names (with `expectedDigest` or `predecessor`). |
| `UNIT_NOT_ALLOWED` | semantic | A unit not allowed for the quantity kind, such as a length in `dB`. |
| `NEGATIVE_TOLERANCE` | semantic | A tolerance below zero. |
| `REVISION_CONFLICT` | semantic | Repair revisions contradict each other. |
| `SELF_APPROVAL` | semantic | The reviewer, a decision's actor, or the signature key is the producer. |
| `ACTOR_MISMATCH` | semantic | Review requested by an actor other than the producer, or a signature key that is not the reviewer's principal. |
| `ROLE_NOT_PERMITTED` | semantic | A role does something the authority matrix does not let it do. |
| `INVALID_TRANSITION` | semantic | A transition the admission state machine does not allow. |
| `STATE_MISMATCH` | semantic | `reviewer`, `revocation`, `signature` or the last transition contradicts `state`. |
| `RIGHTS_CONFLICT` | semantic | A pending or rejected admission grants a right. |
| `PREDECESSOR_MISMATCH` | semantic | A generation's predecessor is missing, extra or wrong. |
| `EPOCH_REGRESSION` | semantic | A generation's revocation epoch is below its predecessor's. |

Messages are fixed text. They never quote a string from the document.

## test-events/v1

One suite (`worker` or `client`) of one run at one commit. Written by #584.

| Field | Type | Rule |
|---|---|---|
| `suite` | `worker` \| `client` | |
| `counts` | 8 counts | `files`, `assertions`, `passed`, `skipped`, `todo`, `assertionFailures`, `setupFailures`, `setupBlocked`. Each equals its tally. `setupFailures` is the number of `setup-failure` files. |
| `files[]` | `{ file, outcome }` | Sorted by `file`, unique. `outcome`: `passed`, `failed`, `setup-failure`, `skipped`. At most 20,000. |
| `events[]` | `{ id, file, titlePath, occurrence, outcome, durationMs }` | Sorted by `file`, then `id`. At most 200,000. |
| `check` | `{ ok, problems[] }` | `ok` is true exactly when `problems` is empty. Problem codes: `empty-report`, `unsafe-path`, `unknown-file-status`, `unknown-test-status`, `invalid-title`, `count-mismatch`, `too-many`; optional `file`, `id`. |

`file` is a repository-relative path ending `.test.(ts|tsx|mjs|cjs|js)`, with no
`.` or `..` segment, no empty segment, at most 270 characters. A title is 1 to
300 characters with no control or line-separator character; a title path has 1
to 20 titles.

**Event id.** `"a_"` + the first 32 hex of SHA-256 over `suite`, `file` and
each title, joined by NUL, with a final part `"#n"` only when the occurrence n
is above 1. Two tests with the same title path in one file are legal; they are
numbered 1..n. `validate` recomputes every id.

**Outcome rules.** Event outcomes: `passed`, `skipped`, `todo`,
`assertion-failure`, `setup-blocked`. `durationMs` is `null` unless the outcome
is `passed` or `assertion-failure`. `setup-blocked` only in a `setup-failure`
file; `skipped` never in one; `assertion-failure` only in a `failed` or
`setup-failure` file.

**No raw logs.** There is no message, stack, stdout or error field, so failure
text cannot enter a record. If a later issue needs redacted failure text, it
adds it in `test-events/v2`, after the redaction of #587 exists.

## browser-receipt/v1

One Playwright shard. Written by #585 from `publicDiagnostics` and
`checkReport` in `scripts/e2e-diagnostics.mjs`.

| Field | Type | Rule |
|---|---|---|
| `shard` | `{ slot, total, planDigest }` or `null` | 1 to 64; `slot <= total`. `null` when the plan was missing or invalid. |
| `outcome` | enum | `passed`, `failed`, `incomplete`, `empty`, `unavailable`. |
| `counts` | 11 counts or `null` | `tests`, `results`, `retries`, `passed`, `failed`, `timedOut`, `skipped`, `interrupted`, `unknown`, `notRun`, `expectedFailed`. `null` exactly when `unavailable`. `tests` is the sum of the 8 per-outcome counts; `retries <= results`. |
| `flaky` | count or `null` | `null` exactly when `unavailable`. |
| `check.problems[]` | `{ code, id?, file?, line?, reason? }` | `code` is one of the 15 codes of `PROBLEM_TEXT` in `e2e-diagnostics.mjs` (the test compares them). `file` is a spec name or `unknown-test`; `reason` is `missing-or-invalid-report`, `invalid-report` or `report-too-large`. |
| `planned`, `completed` | TEST_ID lists | Sorted, unique, at most 100,000. `completed` is a subset of `planned`. TEST_ID is the pattern of `scripts/ci/shards.mjs`. |

Outcome rules: `check.ok` implies outcome `passed`, a shard, and
`completed` equal to `planned`. `passed` needs tests and no failed, timed out,
unknown, interrupted or not-run test. `empty` has no tests. A failed, timed out
or unknown test makes the outcome `failed`.

## manifest/v1

The members of one CI artifact. Written by #586.

| Field | Type | Rule |
|---|---|---|
| `workflow` | `{ path, runId, runAttempt, job }` | `path` matches `^\.github/workflows/[A-Za-z0-9_.-]{1,100}\.ya?ml$`. `runAttempt >= 1`. |
| `artifact` | `{ name }` | `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`. |
| `members[]` | `{ path, size, sha256 }` | Sorted by `path`, unique. At most 10,000; each at most 2 GiB; all together at most 2 GiB. |

A member path is `/`-separated segments of `[A-Za-z0-9._@+-]`, 1 to 128
characters each, no `.` or `..` segment, no segment that starts with `-`,
no segment that is a Windows device name (`con`, `prn`, `aux`, `nul`,
`com1`-`com9`, `lpt1`-`lpt9`, in any letter case, alone or before a `.`), at
most 16 segments and 512 characters. This is the same per-segment rule as
#586 and #587. `manifest.json` at the root is never a member, in any letter case:
`MANIFEST.json` would collide with it on a case-insensitive file system. No
two paths differ only in case.

**Digest binding.** The manifest digest is `manifestDigest(manifest)`: SHA-256
over the canonical JSON of the whole manifest. It is not stored in the
manifest; a `digest` field is `UNKNOWN_FIELD`. The verifier gets the expected
digest from trusted metadata (for example the producing job's output, read by a
later job, or the collector's own record) and calls
`verifyManifest(manifest, expectedDigest)`. Plain `validate('manifest', doc)`
without `expectedDigest` does not check the digest; it is for writers, who
have no trusted digest yet.
A manifest that agrees with itself but not with the trusted digest is refused.

## domain-receipt/v1

One measured check in one domain. Written by #589 (CAD), #590 (export), #591
(spatial), #592 (audio), #593 (MVR, GDTF), #594 (GPU).

| Field | Type | Rule |
|---|---|---|
| `domain` | enum | `cad`, `export`, `spatial`, `audio`, `mvr`, `gpu`; in v2 also `render`, `simulation`. |
| `check` | dotted name | For example `cad.step-readback`. Stable across runs. |
| `measuredAt` | UTC time | |
| `inputs[]` | `{ role, path, size, sha256 }` | Everything the measurement read, by digest. 1 to 64, sorted by `path`, unique. `path` follows the manifest member rule. |
| `oracle` | `{ name, version, independent }` | The tool that computed the value. `independent` is true when it is not the code under test. |
| `receiver` | `{ name, version }` or `null` | The independent receiving application and its revision. |
| `environment` | `{ kind, platform, backend, driver }` | `kind`: `software` or `physical`. The others are short labels or `null`. |
| `measurements[]` | see below | 1 to 256, sorted by `name`, unique. |
| `outcome` | enum | `passed`, `failed`, `incomplete`, `unavailable`. |

A measurement is `{ name, quantity, unit, expected, actual, tolerance,
outcome }`. `expected`, `actual` and `tolerance` are finite numbers or `null`.
`tolerance` is absolute, in the measurement's unit, and never negative.
`outcome` is `pass`, `fail` or `unmeasured`:

- `pass` and `fail` need all three numbers; `pass` exactly when
  `|actual - expected| <= tolerance` in IEEE double arithmetic.
- `unmeasured` has `actual: null`.
- The receipt is `failed` if any measurement fails; otherwise `incomplete` if
  any is unmeasured (`unavailable` is also allowed when all are); otherwise
  `passed`.

**Units.** Closed table; `UNITS` in `schemas.mjs` is the source and the test
checks the schema enums against it.

| Quantity | Units |
|---|---|
| `length` | `m`, `cm`, `mm`, `um`, `in`, `ft` |
| `area` | `m2`, `cm2`, `mm2` |
| `volume` | `m3`, `cm3`, `mm3`, `L`, `mL` |
| `angle` | `rad`, `deg` |
| `mass` | `kg`, `g` |
| `time` | `s`, `ms`, `us`, `ns` |
| `frequency` | `Hz`, `kHz` (sample rate is a frequency) |
| `sample-offset` | `samples` |
| `level` | `dB` |
| `ratio` | `ratio`, `percent` |
| `count` | `count` (topology counts, DMX channels) |
| `data-size` | `B`, `KiB`, `MiB` |
| `luminous-flux` | `lm` |
| `illuminance` | `lx` |
| `luminous-intensity` | `cd` |
| `color-difference` | `deltaE2000` |
| `image-distance` | `px` |
| `frame-rate` | `fps` |
| `power` | `W` |

Units are not converted. A receipt states the unit it measured in.

## repair/v1

A failure linked to one fix attempt. Written by #605. A rejected attempt is
kept as negative knowledge.

| Field | Type | Rule |
|---|---|---|
| `testedSha` | sha-1 | The fix revision, where verification ran. |
| `id` | `r_` + 32 hex | See below. |
| `status` | `verified` \| `rejected` | |
| `failure` | `{ fingerprint, beforeSha, assertions[], evidence[] }` | `fingerprint` is `f_` + 32 hex; #605 defines the normalization. `assertions` are test event ids or browser TEST_IDs that fail at `beforeSha`. `evidence` are `recordDigest`s of the records that show it. |
| `fix` | `{ commits[], patchSha256 }` | Commits oldest first; the last is `testedSha`; `beforeSha` is not one of them; no repeats. |
| `verification` | `{ passed[], failed[], evidence[] }` | At `testedSha`. `evidence` are `recordDigest`s of the independent regression receipts. |
| `recordedAt` | UTC time | |

`id` is `"r_"` + the first 32 hex of SHA-256 over `"repair"`, `fingerprint`,
`beforeSha`, `testedSha` and `patchSha256`, joined by NUL. All lists are
sorted and unique. An assertion in both `passed` and `failed` is
`CONFLICTING_ID`. So is a digest in both `failure.evidence` and
`verification.evidence`: failure evidence is from `beforeSha`, regression
evidence from `testedSha`, and the two differ, so one receipt cannot be both. `verified` needs no failed assertion, every failing
assertion shown passing, and at least one regression receipt. `rejected` needs
at least one failed assertion.

## admission/v1

The reviewer's decision on one evidence record. Written by #615.

| Field | Type | Rule |
|---|---|---|
| `id` | `adm_` + 32 hex | SHA-256 over `"admission"`, `repository`, `testedSha`, subject kind and digest, producer role and principal, joined by NUL. Fixed for the life of the decision. |
| `subject` | `{ kind, digest }` | An evidence kind (the collector's ingestion kinds) and its `recordDigest`. |
| `producer` | actor | Role `producer` or `collector`. |
| `reviewer` | actor or `null` | `null` exactly while `pending-review`. Otherwise role `reviewer` and the actor of the decision. |
| `state` | enum | `pending-review`, `approved`, `rejected`, `revoked`. The state the history ends in. |
| `rights` | per purpose | `retrieval`, `evaluation`, `repair-guidance`: `granted` or `denied`. `training` is always `denied` in v1. |
| `history[]` | `{ from, to, at, by }` | 1 to 3 transitions, in time order. |
| `revocation` | `{ epoch, reason, at, by }` or `null` | Set exactly when `revoked`; matches the revoking transition. `reason`: `superseded`, `incorrect`, `rights-withdrawn`, `security`. |
| `signature` | `{ keyId, algorithm: "Ed25519", value }` or `null` | `null` exactly while `pending-review`. |

An actor is `{ role, principal }`. `role` is an identity of the authority
matrix: `producer`, `collector`, `reviewer`, `local-agent`, `owner`.
`principal` matches the matrix's `keyIdPattern`: the identity's ingestion key
id, or a handle of the same shape. Never an email address or account id.
Principals are opaque handles here: `validate` compares them with each other
but does not look them up. That a principal belongs to the role it is listed
with, and that a key id belongs to the reviewer, is checked by #615 against
the public key registry of #582.

State machine (`ADMISSION_TRANSITIONS`):

```
(none) -> pending-review          by producer or collector
pending-review -> approved        by reviewer
pending-review -> rejected        by reviewer
approved -> revoked               by reviewer or owner
```

`rejected` and `revoked` are final. Self-approval is refused: the reviewer,
and the actor of any decision, must differ from the producer in both role and
principal. The review is requested by the producer itself (same role and
principal). `signature.keyId` is the reviewer's principal and never the
producer's; a record signed with the producer's key is `SELF_APPROVAL`.

A pending or rejected admission grants nothing: every right is `denied`.
Revocation overrides rights: a revoked admission grants nothing, whatever
`rights` says. `rights` then keeps what was granted at approval, as a record of
what is being withdrawn. Consumers read `state` first and use `rights` only
when the state is `approved`.

The `admission` record states map to the `item.state` of `authorize()` in
#582: `pending-review` and `approved` and `rejected` are the same names;
`revoked` is `item.revoked: true`. The authority context writes digests as
`sha256:<hex>`; these records store bare hex, so prefix it when building an
`authorize()` context.

## generation/v1

One approved, signed set of admitted knowledge. Written by #604.

| Field | Type | Rule |
|---|---|---|
| `testedSha` | sha-1 | The repository revision the generation is built for. |
| `number` | integer `>= 1` | |
| `predecessor` | `{ number, digest, revocationEpoch }` or `null` | `null` exactly for generation 1; otherwise generation `number - 1`, by its `recordDigest`. |
| `manifestDigest` | sha-256 | Digest of the generation package's manifest. Its format is #604's; if #604 needs it inside this record, that is `generation/v2`. |
| `admissions[]` | admission ids | 1 to 10,000, sorted, unique. |
| `rights` | per purpose | As in admission. The scope of the whole generation. |
| `revocationEpoch` | integer `>= 0` | Never lower than the predecessor's. |
| `createdAt` | UTC time | Not before the predecessor's (checked with `predecessor`). |
| `signature` | `{ keyId, algorithm: "Ed25519", value }` | Required. |

`validate('generation', doc, { predecessor })` also checks that the given
predecessor's `recordDigest`, number, epoch and repository match.

## kill-switch/v1

The body of the reviewer's signed request `POST /v1/batches/kill-switch`
(authority rule R-11, [authority.md](authority.md#the-kill-switch-request)).
Sent by the reviewer (#615), handled by the ingestion Worker (#599). It only
engages; no record of any kind releases the switch. No free text.

| Field | Type | Rule |
|---|---|---|
| `action` | `"engage"` | The only value. |
| `reasonCode` | enum | `suspected-key-compromise`, `unexpected-traffic`, `unexpected-cost`, `bad-evidence`, `operator-request`. |
| `requestedAt` | UTC time | A real calendar time. |
| `requester` | `{ role, principal }` | `role` must be `reviewer` (otherwise `ROLE_NOT_PERMITTED`); `principal` is the reviewer's key id. |

The request is authenticated by its `sceno-ed25519-v1` signature, not by a
signature inside the record, so it has no `signature` field.

## Signatures

`signature.value` is base64url of a 64-byte Ed25519 signature over
`unsignedDigest(document)`. `validate` checks the shape only. Verifying the key
and the signature is the job of #615 (admission) and #604 (generation), against
the public key registry of #582. The fixture signatures are synthetic bytes
and verify against nothing.

## Versioning and compatibility

- `schema` names the kind and the major version. Every kind has v1.
  `domain-receipt` also has v2: v1 plus the domains `render` and `simulation`
  (#619). Nothing else differs, and a test compares the two files.
- Any change that makes a valid v1 document invalid, makes an invalid one
  valid, or changes what a field means, is a new version: a new file
  `<kind>.v2.schema.json`, a new `$id`, a new `schema` constant, and an entry
  in `LATER_VERSIONS`. The v1 file stays while v1 documents exist.
- There are no open objects and no optional "extension" fields. A later issue
  that needs a field adds it in a new version, with fixtures. It does not
  loosen v1.
- `validate(kind, doc)` judges a record by the version it names. A v1 record
  keeps its rules and its digest, and v1 still refuses what v2 added. A version
  without a schema file is `UNKNOWN_SCHEMA_VERSION`, so a reader from before v2
  refuses a v2 record instead of misreading it: update readers before writers.
- New error codes may be added. Existing codes keep their names and meaning.

## How dependent issues use this

- Writers (#584, #585, #586, #589 to #594, #605, #615, #604): build the record,
  call `assertValidRecord(kind, record)` before writing, and refuse to write on
  error. Use `canonicalJson` and `recordDigest` for any digest of a record.
- The manifest verifier (#586) and the collector (#595): call
  `verifyManifest(manifest, expectedDigest)` with the digest from trusted
  metadata, then compare the artifact bytes against the members.
- Ingestion (#599), storage (#600, #602) and the queue (#601): parse with
  `parseJsonl` of #587, then call `validate(kind, value)` on every record
  and reject any error. Use `recordDigest(record)` as the content address and
  idempotency key; test
  event ids are stable across retries and backfills (#596).
- Admission (#615) and generation (#604): write records that validate, then
  sign `unsignedDigest(record)`. Generation sync passes the installed
  generation as `predecessor`.

## Failure handling

- An invalid document is never partially accepted. Writers refuse to write;
  readers refuse to store or use it.
- A schema file that is not closed, or uses a keyword `json-schema.mjs` does
  not implement, makes `loadSchema` throw a `SchemaError` on first use. Nothing
  is validated against a schema that cannot be fully enforced.
- Bad options throw a `TypeError`.

## Limitations

- `validate` checks one document, plus an optional trusted digest or
  predecessor. Rules across documents are the caller's: that a repair's
  evidence digests name stored records, that a generation's admissions are
  approved and grant its rights, that receipts of all shards form an exact
  partition (#585 `verifyReceipts`), that a test-events document matches its
  Vitest report.
- Duplicate keys in JSON text are resolved by `JSON.parse` (the last wins)
  before `validate` sees the document. Strict parsing is #587.
- Signatures are checked for shape and key id only: the key must be the
  reviewer's principal and not the producer's. The signature itself is not
  verified.
- Event id collision. The agreed id appends `"#n"` as one more part for
  occurrence n > 1. So title path `[t, "#2"]` at occurrence 1 has the same id
  as `[t]` at occurrence 2. A legitimate Vitest file that has both tests gets
  `DUPLICATE_ID` and cannot be recorded. This is rare, and it fails closed: no
  two tests are merged silently. Changing the id is `test-events/v2`, agreed
  with #584. A test pins this behaviour.
- A browser receipt's `counts.tests` is not compared with `planned.length`.
  Report cases without an id, and the plan's view of a test, can differ; the
  shard check in `e2e-diagnostics.mjs` judges that and reports it in
  `check.problems`.
- Times from year `0000` are accepted. They are valid RFC 3339.
- Titles are limited to 300 code points; the #584 adapter limits them to 300
  UTF-16 units, which is stricter for characters outside the BMP. A title the
  adapter writes always passes here.
- Domain tolerance arithmetic is IEEE double. A value on the tolerance boundary
  can round either way; producers should not choose tolerances at the edge of
  their precision.
- Canonical JSON equals Python's `json.dumps` for integer numbers. For
  non-integer numbers (domain measurements) the digest is defined by this
  module's output (ECMAScript number formatting), which Python's `repr` of a
  float does not always match.
- What the units mean physically, and whether a domain's oracle is truly
  independent, is not checked: the record states it and the domain issue's
  review checks it.

## Differences from the #584 to #586 adapters

Checked against the open drafts of the adapters (#641 test events at
`2fdfd9a`, #642 manifest at `c3f8bf9`, browser receipts on
`claude/int-05-browser-receipts` at `9996f9a`). Their own fixtures produce
byte-identical records here and validate with no error. Where they differ,
this module is stricter, and the adapters should match it:

1. A test title with a lone surrogate. The test-events adapter's title check
   lets it through and its validator accepts the record. Here it is
   `MALFORMED_STRING`. The adapter should reject any title or file name that
   is not well-formed (`String.prototype.isWellFormed`).
2. A manifest member `MANIFEST.json` (any case of `manifest.json`) at the root.
   The manifest adapter accepts it. Here it is `CASE_COLLISION`.
3. A browser receipt `check.problems[].reason` outside the three reasons
   listed above. The receipt builder passes any `^[a-z][a-z-]{0,40}$`
   reason. Its own command line only passes the three, so its records agree.
4. Both sides share the id collision under Limitations: a title path ending
   in `"#n"` at occurrence 1 has the id of the same path without it at
   occurrence n. Both refuse such a file with a duplicate id. A fix changes
   the id algorithm, so it is `test-events/v2`.

## Rollback

Revert the pull request. Nothing outside the repository changes: no setting,
no deployment, no stored data. Records already written by later issues would
then have no shared validator; revert those first.
