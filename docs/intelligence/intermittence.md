# Consistent and intermittent failures (SCENO-INT-25, #605)

[repair.md](repair.md) accepts one independent passing run as a repair. A test that fails only sometimes can give that pass with no fix at all. `scripts/intelligence/intermittence.mjs` reads several trusted runs of one commit and says whether each failure repeats.

It is advisory. It changes no repair record, job or gate, and it does not retry tests.

## Input

`classifyRuns(runs)` takes 2 to 64 entries of `{ package: { manifest, bytes }, trusted }`, the same evidence `qualifyRepair()` takes. Each is checked against its separately trusted metadata. All runs must share the repository, commit, suite, workflow and job. A re-run counts as a separate run; giving the same attempt twice is refused.

## Report (`sceno.intelligence.intermittence/v1`)

One entry per failure fingerprint seen in any run, with counts of `failed`, `passed` and `notRun`:

| Verdict | When |
|---|---|
| `intermittent` | it failed at least once and passed at least once |
| `consistent` | it failed in at least 3 runs and never passed |
| `not-established` | it failed in 1 or 2 runs and never passed |

A skipped, missing or setup-blocked test is `notRun`, never a pass. `validateIntermittence(report)` recomputes the fingerprints, verdicts and digest, requires 2 to 64 different runs, and refuses any extra field. The digest is not a signature: a valid report is well formed, but only `classifyRuns()` checks that its runs are real.

## Use with a repair

`repairSupport(repair, report)` compares a #583 `repair/v1` record with a report for the commit before the repair:

- `supported`: the failure was consistent there.
- `weak`: it was intermittent (`intermittent-before-repair`) or seen too few times (`too-few-runs`). A pass afterwards may be luck.
- `none`: the repair is not verified, or the report does not cover it.

A repair record or a report that fails its own validation is refused with an error.

## Evidence and limits

```bash
node --test scripts/intelligence/intermittence.test.mjs
```

- 8 tests on synthetic events. No report from real CI runs exists yet. That needs collected runs of one commit (#588, #596).
- Three failing runs is a chosen minimum, not a proof. A test that fails 80% of the time fails three times in a row about half the time (0.8³ = 0.51), so `consistent` means "no pass seen", not "always fails".
- The cause is not identified. A slow runner, test order and a race look the same here.

To roll back, revert the commit. Nothing imports this module.
