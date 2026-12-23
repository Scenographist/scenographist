# Learning loop

`scripts/intelligence/learning-loop.mjs` joins the separate parts of verified learning into one supervised, offline path (SCENO-INT-32, #612; SCENO-INT-37, #617). It runs no model, trains nothing, makes no network call and holds no key.

## The path

1. `qualifyRepair` ([repair.md](repair.md)) judges a repair from two pinned CI runs.
2. `verifySealedPatch` ([isolated-verification.md](isolated-verification.md)) checks the same change in isolation. `isolatedProof` turns that receipt into the entry for the owner's qualification catalogue: who verified the repair, who wrote it and which tasks it was learned from.
3. The reviewer signs the admission ([admission.md](admission.md)), and `VerifiedMemory.admit` accepts the repair.
4. Sealed evaluation ([sealed-memory-results.md](sealed-memory-results.md)) decides promotion.
5. `signLearned` signs exactly the promoted generation, and `LearningLoop.install` puts the package in the on-disk store ([generation-sync.md](generation-sync.md)).
6. The curriculum measures the active generation. Revocation or an operator rollback moves both the memory and the store.

## What is refused

| Code | Meaning |
| --- | --- |
| `untrusted-verification` | the receipt doesn't match the digest supplied separately by the verifier |
| `not-isolated-pass` | not a pass, or made without filesystem and network isolation |
| `not-independent` | the verifier wrote the patch, or a name isn't a plain identifier |
| `other-change` | the receipt starts at another commit, or its result isn't the exact tree of the fixed commit |
| `nothing-approved` | the memory holds only the empty baseline |
| `not-the-approved-generation` | the signed package isn't exactly the promoted generation, even if its signature is valid |
| `out-of-step` | the memory has moved since the package was installed |

`VerifiedMemory.admit` also refuses, as `not-independent`, a patch whose author is the approving reviewer or the verifier. This applies when the catalogue entry has an `author`, which `isolatedProof` always sets. The checks accept only strings as names.

## Revocation and rollback

- Read through `LearningLoop.read`, not the store, so that a change on the memory side takes effect at once.
- `rollback(target)` is for the supervising operator. It moves the memory, then the store. If the older package no longer passes every check, the store is left disabled.
- After a revocation, call `follow()`. A package signed under the old epoch can't be reused: the reviewer signs the surviving generation again, as the next number in the lineage.

## Limits

- The memory lasts only as long as the process, unless it is kept in a file ([memory-store.md](memory-store.md)). The link between its generations and installed packages always ends with the process. After a restart, `LearningLoop.read` works again as soon as the memory has been reopened, but `follow` and `rollback` disable the package, and the reviewer must sign it again.
- The owner states `sourceTasks`. A wrong list could let a task a repair was learned from count as fresh.
- The tests use a synthetic repository, fixed test keys and synthetic model outputs. They show that the parts fit and refuse. They are not evidence for any intelligence level.
- Where the host has no Bubblewrap sandbox, the tests write the isolated receipt by hand. Hosts with it run the real check.

## Checks and removal

```bash
node --test scripts/intelligence/learning-loop.test.mjs scripts/intelligence/verified-memory.test.mjs
```

To remove it, revert the commit. Nothing else imports the module and nothing it writes needs migrating.
