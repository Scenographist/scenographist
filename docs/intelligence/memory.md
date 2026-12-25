# Verified memory and learning loop (SCENO-INT-32, #612)

`scripts/intelligence/memory.mjs` turns verified repairs into knowledge generations. On fresh tasks only, it decides whether a new generation may replace the active one.

**It never trains a model or changes weights.** A generation is a list of content-addressed knowledge entries. Any record that carries a weights, adapter, checkpoint or training field is refused with `training-not-allowed`.

The module is offline and deterministic. It uses no clock, randomness, network or filesystem. Every function returns new objects and leaves its inputs unchanged.

## Contracts (v0, provisional)

The loop consumes outputs of issues that have not landed:
- repairs from SCENO-INT-25 (#605);
- reviews from SCENO-INT-35 (#615);
- sealed evaluation results from SCENO-INT-29 (#609);
- generation sync from SCENO-INT-24 (#604).

Until those land, it reads them through the small closed contracts below. SCENO-INT-03 (#583) owns the closed schemas, and these move to it when it lands. Unknown fields are refused.

| Schema | Produced by | Fields |
| --- | --- | --- |
| `sceno.intelligence.repair/v0` | #605 | `id`, `fingerprint` (SHA-256), `beforeSha` and `afterSha` (40-hex, different), `patchDigest`, `producer`, `sourceTasks`, `reproduction {command, beforeExit, afterExit}`, `regression {receiptDigest, sha, verdict, checker}`, `summary`, `outcome` (`proposed` or `abandoned`) |
| `sceno.intelligence.review/v0` | #615 | `subject` (the repair id), `reviewer`, `decision` (`approve` or `reject`), `reason` |
| `sceno.intelligence.memory-entry/v0` | this module | `kind` (`repair` or `negative`), `fingerprint`, `patchDigest`, `sha`, `summary`, `sourceTasks`, `evidence {repair, reviewer, receiptDigest}`, `id` |
| `sceno.intelligence.generation/v0` | this module | `parent` (digest or null), `round`, `baseSha`, `entries` (sorted ids), `digest` |
| `sceno.intelligence.longitudinal-decision/v0` | this module | `candidate`, `outcome` (`promote`, `hold` or `reject`), `reasons`, `fresh`, `excluded`, `comparisons`, `limits` |

Identities follow the separate roles of SCENO-INT-02 (#582): `producer:`, `collector:`, `reviewer:` or `agent:`, followed by a name.

Entry ids and generation digests are SHA-256 over canonical JSON: keys sorted, no whitespace, with the `id` or `digest` field itself left out. The test fixtures were reproduced with Python's `json.dumps(sort_keys=True, separators=(',', ':'))` and `hashlib`.

## Admission

`admitRepair(repair, review)` returns one of three statuses.

**`admitted`** requires all of the following:
- the reviewer is a `reviewer:` identity;
- the reviewer is neither the producer nor the regression checker;
- the regression checker is not the producer;
- the reproduction fails before the change and passes after it;
- the regression receipt passes and was taken at the after commit;
- the reviewer approved.

**`negative`** means the repair was independently reviewed and is evidence that an approach does not work. Causes:
- the reviewer rejected it;
- the producer abandoned it;
- the reproduction still fails;
- the regression receipt failed.

The entry is anchored to the failing commit. It records an approach not to repeat and is never stored as a repair.

**`refused`** means the record is not knowledge of any kind. Causes:
- the record is malformed;
- self-approval or a self-taken receipt;
- the review names another subject;
- the failure never reproduced;
- the approved receipt comes from another revision.

## Consolidation and generations

`consolidate(entries)` does three things:
- It collapses exact duplicates.
- It refuses an entry whose id does not match its content (`tampered`).
- It holds back contradictions. A contradiction is the same patch for the same failure recorded both as working and as not working. Both entries are left out and reported in `conflicts`, never resolved silently.

The output order does not depend on the input order.

`buildGeneration` names its parent, round and base commit. Its digest does not depend on entry order.

## Longitudinal evaluation

`evaluateLongitudinal` compares a candidate generation with each reference generation: normally its parent and the first approved generation, `store.approvedRoot`.

**Which tasks count:**
- A task counts only if it is fresh, meaning introduced after the candidate's round.
- A task is also excluded if any candidate entry was learned from it. Such tasks are contaminated and listed in `excluded` with their reason.

**Outcomes:**
- **`reject`** when either limit is breached against any reference:
  - more than `maxNewFailures` fresh tasks that passed now fail (default 0);
  - any capability's mean score drops by more than `maxCapabilityDrop` (default 0.05).
- **`hold`** in these cases:
  - fewer than `minFreshTasks` fresh tasks (default 5);
  - a missing result;
  - the parent is not among the references (`no-parent`);
  - no fresh task newly passes against the parent (`no-improvement`), so a tie is never promoted;
  - the mean score falls against any reference (`no-gain`).
- **`promote`** otherwise.

Improvement is measured against the parent, the generation being replaced. The anchor only guards against regression, so a candidate may repair a parent that fell behind it. When the parent already passes every fresh task, nothing can be promoted until harder fresh tasks are added.

Comparing with the anchor catches slow drift. In the fixture, routes drop 0.04 per step, so each step stays under the limit, but the drop is 0.08 against the anchor.

## Local store, revocation and rollback

**`install(store, generation, decision, entries)`** accepts a generation only if all of these hold:
- it is untampered;
- the decision is for it and says `promote`;
- it is a child of the active generation (anything else is `stale`);
- `entries` holds every entry it names, untampered (otherwise `unknown-entry`);
- none of its entries makes a revoked claim.

**`revoke(store, entry, epoch, reason)`** revokes the entry's *claim*: its kind, failure fingerprint and patch digest (`claimOf`). New wording, evidence or reviewer does not bring a revoked claim back. The opposite claim (the patch does not work) and other patches are separate claims. A revocation is permanent in that store; there is no way to lift one.

It needs an epoch strictly above every earlier one. A replayed or out-of-order revocation is refused as `stale-epoch`. Every generation holding the claim becomes invalid, and the store rolls back to the newest valid ancestor, or to nothing.

**`rollback(store, target)`** moves the store back to a valid ancestor in the active lineage.

## Tests

```bash
node --test scripts/intelligence/memory.test.mjs
```

The suite contains:
- 17 admission fixtures;
- a `freshTasks` test (the shared fresh-task rule, also used by SCENO-INT-37);
- 11 longitudinal scenarios;
- tests for consolidation, generations, the store and the no-training rule.

Mutation check: each of these was removed or weakened in turn, and the suite failed every time:
- the self-approval check;
- the reproduction check;
- the conflict hold-back;
- the freshness check;
- the contamination check;
- the strict epoch;
- the entry tamper check;
- the stale-parent check;
- the training-field code.

CI picks these tests up through the `scripts/intelligence/*.test.mjs` step that #641 adds. This change does not edit any workflow.

## Limitations

- **Provisional contracts.** The v0 inputs are provisional until #583, #605, #615, #609 and #604 land. The fields this module needs are posted on #583.
- **Mock inputs only.** Fixtures are synthetic: hex values are hashes of readable labels, not real commits or receipts. Nothing here proves the loop on real repairs or real models.
- **Trusted fields are not checked.** The module trusts the `introducedRound` it is given and does not verify a seal. Sealing belongs to #609.
- **Contamination is narrow.** It is detected only through `sourceTasks`. Paraphrased or near-duplicate tasks are not detected.
- **No signatures.** Reviewer identity is a declared string. Signed decisions belong to #615.
- **In-memory store.** The store is a plain object. Atomic on-disk install belongs to #604.
- **Unicode edge cases.** Canonical JSON follows JavaScript `JSON.stringify`. Lone surrogates and similar edge cases may serialise differently in other languages.

## Failure handling and rollback

- Every refusal returns `problems` with a stable `code` and leaves the store unchanged.
- A bad generation is undone with `revoke` or `rollback`. Neither deletes anything: old generations and revocation records stay in the store.
- To remove the feature, revert the PR. It adds only this document, the module, its test and its fixtures. Nothing imports them.

## Verified local integration

Use VerifiedMemory for the supervised integration. The earlier v0 helpers are
deterministic decision fixtures. VerifiedMemory requires the closed repair/v1
record, its exact repair qualification digest from an independently trusted
source, and the current signed admission for that record and revision. The
qualifier, producer and signing reviewer have distinct principals. Purpose
rights are checked again before use. An empirically unsuccessful patch may be
admitted as negative knowledge. A contradictory positive claim for the same
failure and patch prevents promotion.

The owner configures the local admission authority, trusted qualification and
evaluation readers, task catalogue, baseline commit and curriculum. A trusted
evaluation receipt binds repository, admission epoch, evaluation purpose, task
catalogue digest and generation digests. Duplicate, malformed or out-of-range
scores are refused. Promotion recomputes the decision against the active
parent and original baseline using only tasks fresh for every participant.
A successful receipt is single use for promotion, including across an
operator rollback in the same process.

The curriculum measures the active verified generation. It reports gaps,
unmeasured skills and prerequisites separately. Comparison uses the same
fresh tasks for both approved generations. A rights withdrawal invalidates
affected generations and rolls back to the newest valid ancestor. Old
evaluation epochs are refused. These paths make no external requests or
changes to model weights.

### What an entry counts as

`standing()` lists every admitted entry with one state. **Only `verified` is in use.**

| State | Meaning |
| --- | --- |
| `proposed` | A reviewer admitted it, but no evaluation has promoted it, or the memory went back to before it. |
| `verified` | It is in the active generation, which passed on fresh tasks. |
| `withdrawn` | Its admission was withdrawn or changed. The same claim is never accepted again. |
| `expired` | Its approval is older than the owner allows. |

A repair that nobody admitted isn't in the memory at all.

### Expiry

`limits.maxAgeDays` says how many days an approval lasts, counted from the reviewer's signed decision. **The owner sets it. Without it, nothing expires.**

- When an entry in use expires, the memory goes back to the newest generation without it. A restart, a restored backup or an operator rollback doesn't bring it back.
- **Once an entry has expired, it stays expired**, also if the clock is put back or the limit is raised. The claim isn't withdrawn: it can return as a new record, once someone has qualified, reviewed and evaluated it again.
- An expired failure still blocks a success for the same patch. A failure that was withdrawn as a mistake doesn't.
- Don't withdraw the old approval of a claim that was renewed. A withdrawal covers the claim, so the renewed entry would go too, for good. Revoking the reviewer's key has the same effect.
- A memory that was kept with a limit doesn't open without one. The owner may change the number. A limit with an unknown name is refused.
- An expired failure still blocks the same patch from being promoted as a success.
- If the clock says that an approval is still to come, every call is refused with `clock` and nothing is changed. Once the clock is right, the memory is too.
- **A clock that runs ahead does lasting harm:** entries expire for good, and need a new review. Use a machine whose clock is kept right.

The integration is single-process and exercised with synthetic qualification
and evaluation receipts. [learning-loop.md](learning-loop.md) joins it to the #605
qualification, the #616 isolated verification, the #609 scorer and the #604
on-disk store, and [memory-store.md](memory-store.md) keeps the memory across restarts; a real evaluation has not been run. Candidate processes should receive scoped calls and never the
authority, store, trusted readers or operator rollback handle.

Withdrawing an admission, for any reason, revokes the claim. The same patch for
the same failure is then refused as `revoked-claim`, even when it is recorded,
qualified and signed again. This includes withdrawals for `superseded` or
`rights-withdrawn`, not only `incorrect`.
