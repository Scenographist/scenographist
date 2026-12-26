# Approved generation local synchronization

SCENO-INT-24 (#604) uses the existing `sceno.intelligence.generation/v1` and [admission/v1 authority](admission.md). The reviewer signs the generation with Ed25519 over the UTF-8 `unsignedDigest(generation)`. The generation binds the digest of a closed `sceno.intelligence.generation-manifest/v1`. Its entries are ordered by admission ID and each entry contains only `admissionId`, `decisionDigest` and UTC `expiresAt` in ISO format with milliseconds.

The collector supplies a fresh, separate admission snapshot with `epoch` and `records` from the trusted local admission authority. The bundle contains the signed generation, manifest and evidence documents in the same order. It supplies neither the registry nor the authority snapshot. Evidence keeps its original repository, tested SHA and record digest. The generation quotes the intended target SHA. The consumer verifies the current approved decision, its independent reviewer signature, exact evidence digest and allowed rights for each purpose. Training is denied by v1. A catalogue claims row cannot substitute for a current decision.

## Local API

- `signGeneration(input, options)` runs on the reviewer side. It requires a reviewer private key supplied by the caller and checks the committed authority matrix. Each selected admission needs an explicit expiry. The trusted reader also enforces `maxApprovalAgeMs` against the signed decision timestamp.
- `new GenerationStore(directory, options)` uses an existing collector-owned private directory. Pass `repository`, `readAuthority()`, `controls()`, `clock()` and `maxApprovalAgeMs`. Use a coherent authority read such as the merged admission store's `read()`. Controls return the current trusted public key registry and kill-switch value. Use a trusted UTC wall clock (`Date.now`).
- `install(bundle)` checks signatures, rights, evidence and the exact authority epoch. It requires the first generation or the exact successor of the latest installed generation. A repeat of the current head is idempotent.
- `read(purpose, testedSha)` rechecks decision freshness, key status and epoch. An empty or disabled store returns `null`. Each read requires the expected target revision and an explicit granted purpose.
- `rollback(digest)` can activate a retained earlier ancestor only after all current checks pass. `rollback(null)` disables use even after revocation. The head remains the most recently installed generation, so rollback does not reopen an old generation number.

The store holds at most four signed packages and 16 MiB. When a new package doesn't fit, the oldest ones are dropped, so there may be fewer to roll back to. A package that doesn't fit on its own is refused as `store-full`.

**A withdrawal counts for the evidence, not only for one approval.** If any approval of the same evidence was revoked, a package that holds that evidence is refused as `revoked-evidence`, as the server does.

 A collector lock serializes writers. A staged file is flushed, the authority is checked again, and an atomic rename switches the local state. The containing directory is flushed for durability. A failure before rename leaves prior state intact. A crash after rename or a directory-flush error requires reading the store before retrying.

## Checkpoint against a restored store

Old store bytes stay valid until their approvals expire, so putting back a copy could reactivate an earlier generation or a store the owner had disabled. The optional `checkpoint` option detects this:

```js
new GenerationStore(directory, { ...options, checkpoint: new FileCheckpoint('/separate/collector/directory/checkpoint.json') })
```

The checkpoint is one `sceno.intelligence.generation-checkpoint/v1` document. It holds the digest of the whole store state (`current`) and, only while an update is in flight, the digest of the next one (`pending`). Every read and update compares the store with it. An update that was cut short is settled by the first read after it, under the collector lock, so what was read once can't be put back. If a killed collector left its lock, reads are refused as `store-busy` until it is removed. Any object with `read()` and `write(value)` can replace `FileCheckpoint`, for example one on another machine.

| Code | Meaning | Recovery |
|---|---|---|
| `store-restored` | The store is not the state last recorded, or was deleted | Find out why. To accept the present bytes deliberately, call `adoptCheckpoint(digest)` with the `recordDigest` of the reviewed `generations.json` document |
| `checkpoint-missing` | The store has history but there is no checkpoint | Same. This also applies the first time an existing store gets a checkpoint |
| `invalid-checkpoint` | The checkpoint is not a closed v1 document | Restore or adopt |
| `checkpoint-inside-store` | The file is in the store directory, where one restore would cover both | Move it |
| `store-changed` | The state differs from the digest given to `adoptCheckpoint` | Review the state again |

The intent is written before the rename and confirmed after it. After a crash between the two, both the old and the new state are accepted until the next read or update, which settles it.

Limits: without the option nothing changes. The checkpoint does not help if the same copy or the same person restores both places, so keep it where agents and store backups cannot write. It says that the bytes are current, not who wrote them.

## Failure and recovery

The collector reports stable refusals for stale epochs or forks, absent or expired approvals, rights escalation, unknown or revoked reviewer keys, invalid signatures, digest mismatches and a busy store. An unavailable authority fails closed. Epoch advancement invalidates every older package for use and rollback. A lower epoch than the installed head or an epoch already observed by the process is refused. A regressing process clock also fails closed. To resume, the reviewer issues the next generation with the current epoch and live admissions, preserving the signed head as predecessor.

After a collector crash, confirm the writer is stopped before removing its empty `generation.lock`; the existing `generations.json` remains the readback source. Staging directories from an interrupted process can then be removed by the local owner. Keep the collector directory and trust callbacks outside the agent's write access. The local history alone cannot show that the store directory was put back to earlier bytes; the checkpoint above covers that. No network transport, live key registry, commissioning or endpoint changes are part of this offline path.

Run `node --test scripts/intelligence/admission.test.mjs scripts/intelligence/generation-sync.test.mjs`. The fixtures use fixed test-only keys. The tests cover independent approval, signature aliases, tampered manifest and evidence, purpose escalation, lineage replay, expiry, monotonic revocation, lock contention and rechecking approval at activation.
