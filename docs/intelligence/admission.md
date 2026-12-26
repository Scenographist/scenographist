# Admission authority (SCENO-INT-35, #615)

`scripts/intelligence/admission.mjs` is the offline core of independent
knowledge admission. Evidence enters as a `pending-review` record, and only a
reviewer who did not produce it can approve or reject it. Each decision is
signed with Ed25519 and grants rights one purpose at a time. Revocation is
signed too and raises a monotonic revocation epoch. Records are
`admission/v1` (#583, `schemas/intelligence/admission.v1.schema.json`), and
authority comes from the committed matrix (#582,
`docs/intelligence/authority-matrix.json`). This module changes neither.

Storage sits behind a two-method interface, so a D1 or Durable Object
backend can be added later without touching the rules. This module provisions
nothing, calls no network, and holds no real key.

## What it enforces

| Rule | Where | Code on refusal |
|---|---|---|
| Only a producer or collector opens a review (state `null → pending-review`) | `requestReview` | `role-not-permitted` |
| Only the `reviewer` role decides, under matrix R-08 (`sign` on `admission-decision`, not producer of the item, receipt-bound) | `decide` | `role-not-permitted`, `not-authorized` |
| The reviewer principal, and the signing key, are never the producer's | `decide`, schema `SELF_APPROVAL` | `self-approval` |
| A principal registered under another identity (for example a reviewer key that produced the evidence) cannot act in a different role | `decide`, `revoke` | `principal-role-mismatch` |
| The signing key is registered, active, a reviewer key, the decider's own key, and matches the private key used | `decide`, `verifyAdmission` | `unknown-key`, `revoked-key`, `key-not-reviewer`, `key-mismatch` |
| No decision is signed while the kill switch is engaged **or its state is unknown** (matrix P-05: anything but an explicit `false` counts as engaged) | `decide` | `not-authorized` (detail names `P-05`) |
| Exactly the four purposes, each `granted` or `denied`; `training` always `denied`; a rejection grants nothing | `decide` | `rights-invalid`, `rights-conflict` |
| Transitions follow `ADMISSION_TRANSITIONS`; no step is dated before the previous one | `decide`, `revoke` | `invalid-transition`, `time-order` |
| A reviewer revokes only its own decision (R-10); the owner revokes any decision, in person only (R-17); nobody else revokes | `revoke` | `not-own-decision`, `not-authorized`, `role-not-permitted` |
| A record that is pending, rejected or revoked grants nothing | `effectiveRights` | n/a |
| The registry has unique key ids and public keys, Ed25519 only, at most two active keys per identity (as the ingestion verifier requires) | `checkRegistry` | `invalid-registry` |
| A stored record is re-verified each time it is read; a decision names the digest of the version it read | `AdmissionAuthority` | `stale-record`, `conflict`, `not-found`, `bad-signature`, `invalid-record`, `store-conflict` |

`ADMISSION_CODES` documents every code. Every thrown error is an
`AdmissionError` that carries a `code` and a `detail`. `verifyAdmission`
never throws: it returns `{ ok: true }`, or `{ ok: false, code, detail }`.

## Interpretations, to review

These choices follow from the #583 schema and the #582 matrix. They are
written down here so a reviewer can disagree with each one directly.

1. **Signed bytes.** The signature covers the UTF-8 bytes of the 64-hex
   `unsignedDigest(record)`, the canonical digest of the record without its
   `signature` field. `signingBytes(record)` returns those bytes.
2. **An owner revocation is signed with the record's reviewer key.** The
   schema requires `signature.keyId == reviewer.principal`, and the owner
   holds no ingestion key (R-19 only lets the owner write the registry). The
   owner authorizes the revocation (`interactive: true`), and the history and
   `revocation.by` record the owner. If the owner should sign with a key of
   their own, admission/v1 must change in #583 first.
3. **When a reviewer key is compromised, revoke the key, not each record.**
   Mark the key `revoked` in the registry. `verifyAdmission` then refuses
   every record that key signed (`revoked-key`), which withdraws all of its
   grants at once.
4. **The kill switch does not block revocation.** P-05 blocks `post`,
   `sign`, `install` and `consume`. Withdrawing rights must still work while
   ingestion is stopped. Posting the revoked record to ingestion still waits
   for the switch to be released.
5. **The authority assigns the revocation epoch** (stored epoch + 1). Any
   epoch the caller passes is ignored.

## Interfaces

```js
import { requestReview, decide, revoke, verifyAdmission, effectiveRights,
  admissionBatchRequest, killSwitchRequest, AdmissionAuthority, FileStore } from './scripts/intelligence/admission.mjs';

const auth = new AdmissionAuthority({ store: new FileStore('admissions.json'), publicKeys });
const pending = auth.submit(requestReview({ repository, testedSha, subject, producer, at })).record;
const approved = auth.decide(pending.id, recordDigest(pending), {
  decision: 'approved', reviewer, rights, at, keyId, privateKey, killSwitchEngaged: false });
const request = admissionBatchRequest([approved], { keyId, privateKey, timestamp, nonce }); // POST /v1/batches/admission
```

A store implements `read() → { version, epoch, records }` and
`write(next, expectedVersion)`. `write` must refuse a stale
`expectedVersion` (compare-and-swap). `MemoryStore` serves tests.
`FileStore` writes a temporary file, fsyncs it and renames it over the
target, so a crash leaves either the old state or the new one. Writers take
turns through a lock directory, `<ledger>.lock`. A writer that was killed
leaves it behind, and everything that needs it is refused as `store-busy`:
remove it by hand once no writer is running.

**Give `FileStore` a checkpoint** (`{ checkpoint }`, from
[checkpoint-authority.md](checkpoint-authority.md) or a `FileCheckpoint`
outside the ledger's directory). Without one, putting back a copy from before a
revocation makes the withdrawn approval count again, in the ledger and in every
generation that relies on it. With one, the copy is refused as
`store-restored`. A write that was cut short is settled by the first read after
it, on the side that the file holds. A revocation that was neither reported as
done nor read since is not protected: revoke again. For a ledger that already exists, the owner reviews it and
calls `adoptCheckpoint(recordDigest(ledger))` once.

`admissionBatchRequest` and `killSwitchRequest` produce requests that
`verifyIngestionRequest` (#582) accepts. The tests check this.

## Evidence

Run:

```bash
node --test scripts/intelligence/admission.test.mjs
```

CI runs it in `validate` through the existing
`node --test scripts/intelligence/*.test.mjs` step.

- 13 tests, all passing, on base `6f242687`. Every key comes from a fixed
  seed and exists only in the test; no real identity or registry is used.
- Mutation check: disabling the self-approval guard, the kill-switch
  default, the epoch increment, or the signature verification each makes
  at least one test fail (1, 1, 1 and 2 tests respectively).

## Limitations

- **Offline core only.** No D1 or Durable Object store, no Worker route, and
  no deployed registry. A Worker backend must implement the store interface
  with the same compare-and-swap rule.
- **The Worker checks signatures on arrival only.** Ingestion checks each
  record's own signature ([ingestion.md](ingestion.md), "Signed decisions"),
  but does not check stored records again when a key is revoked later.
  [admission-recheck.md](admission-recheck.md) lists the approvals affected.
- **Registry key status is all that limits a key in time.** Nothing records
  when a key became valid or invalid, so a record signed before a key was
  revoked also stops verifying. This is deliberate (fail closed), but it
  means that revoking a key ends every approval it signed. **Such an approval
  can't be given again for the same item**: its id comes from the repository,
  commit, subject and producer, and that id stays refused as `revoked-key`.
  The way out is new evidence, for example from a new run on a later commit.
  A second review of the same item needs a versioned id, which doesn't exist
  yet. So replacing a reviewer key costs its approvals. The old key can stay
  `active` for a time, but the registry takes only two active keys per role,
  and only the old private key can withdraw one of its approvals.
  **No key expires by itself**: a key nobody revokes stays valid. What does run
  out is each approval, after the consumer's `maxApprovalAgeMs`.
- **Producer names are taken as given.** A producer that isn't in the key
  registry is only a name. The rule against approving one's own work is as
  strong as the collector's proof of who produced the item.
- **Generation synchronization (#604) is not here.** It needs INT-22 (#602).

## Rollback

The change adds new files only (`scripts/intelligence/admission.mjs`, its
test and this document). Reverting the PR removes them. No schema,
workflow, Worker, setting or resource changes.
