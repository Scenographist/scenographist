# Research loop

SCENO-INT-37 (#617). [curriculum.md](curriculum.md) measures which capabilities fail on fresh tasks. `scripts/intelligence/research-loop.mjs` takes it from there to a finding that may be used. It runs no model, reads no network and signs nothing. **No real gap has been researched with it.**

| Step | Function | Who does the work |
| --- | --- | --- |
| 1. Find what is missing | `discoverGaps` in the curriculum | Evaluator |
| 2. Knowledge or reasoning? | `diagnose` | Evaluator |
| 3, 4. Order the gaps and write assignments | `plan` | Owner sets the ratings and limits |
| 5. Collect candidate findings | a `research-finding/v1` record | Collector |
| 6, 7. Check rights and provenance, and verify | a `finding-verification/v1` record, `screenFinding` | Rights checker, verifier and evaluator |
| 8. Admit | the signed [admission](admission.md), then `standing` | Reviewer |
| 9, 10. Measure again and record the change | `outcome` | Evaluator |

## Knowledge or reasoning

Each failing task is repeated without help, and again with a reference that holds the fact.

| Without | With the reference | Cause |
| --- | --- | --- |
| always fails | always passes | `missing-knowledge`: research can help |
| always fails | always fails | `failed-reasoning`: more reading won't help |
| anything else | | `unstable` |
| fewer runs than the owner's `minRuns` | | `undetermined` |

A diagnosis names the generation it ran on and the `minRuns` it used. `plan` refuses one from another generation, or with fewer runs than the owner asks now.

Only a gap with some missing knowledge becomes an assignment. The others are listed for a person.

**Every task that was diagnosed is spent.** Someone wrote down what it needs, so it can't measure progress any more. Keep the `exposed` lists of all rounds, and pass them to `outcome`.

## The owner's choices

`minRuns`, `maxFindings` and `maxDays` have no defaults: a missing one is refused. `ratings` gives each capability a `userImpact` and a `correctnessRisk` from 1 to 5. Gaps are ordered by the product of the two, then by risk, by lower level and by larger deficit. That order is this module's proposal. A capability without a rating is listed as `unrated` and gets no assignment.

## What a finding counts as

`standing` works it out again from the records each time, so a withdrawal, a revoked decision or a revoked reviewer key counts at once.

| Status | Meaning |
| --- | --- |
| `proposed` | Something is missing. `needs` lists it: `screen`, `verification`, `rights` or `admission` |
| `admitted` | May be used, for the listed rights only |
| `contradicted` | Another finding gives a different value for the same topic. Both wait for a person |
| `refused` | Malformed, from a source that isn't allowed, late, over the limit, or it holds a hidden answer |
| `refuted`, `withdrawn`, `expired` | No longer in play |

- **A check that wasn't run is not a check.** `not-run` leaves the finding `proposed`.
- **A right that nobody verified is not a right.** Rights need a basis and a checker who isn't the author. Training is never granted.
- **The author, verifier, screener and reviewer are different names.** The check can't tell whether two names are one person. The rights checker may also be the reviewer.
- **A confirmation names the source and a run.** The verifier records the digest of the source they read, which must be the finding's, and the receipt of a run made for this finding alone. This module doesn't open the receipt.
- **A warning counts whoever gives it.** A refutation, or a screen that found something, stops a finding even if it comes from its author.
- **One reviewer's no stands.** If any decision on the same bytes was a rejection, was revoked, or can't be read any more because the reviewer's key was revoked, another approval doesn't help. Change the finding and start again.
- **Dates must fit.** A check, screen or approval from before the finding, or still to come, doesn't count.
- **The approval covers exact bytes.** Admission v1 has no kind for findings, so the reviewer approves an artifact manifest that lists the SHA-256 of `canonicalJson(finding)`.

## Keeping the evaluation sealed

- An assignment says how many tasks failed, and never which. `routeResearch` does list them, so its requests stay with the evaluator.
- `screenFinding` looks in every text of a finding for hidden answers, the canary and copied questions. Invisible characters, spaces, accents and the usual look-alikes, such as `I`, `l` and `1`, don't hide them. A finding with control characters is never clean, nor is one with a word that mixes Latin with Cyrillic or a similar script. A rare look-alike or a paraphrase isn't found. Answers under 12 characters can't be searched for: `unchecked` counts them, also in `standing`.
- **Even yes or no is a hint.** Someone who may ask often enough can work out an answer. So an assignment gets `maxFindings` screens in all, and the evaluator keeps the list of those done. Keep screens and the reason `holds-a-hidden-answer` with the evaluator, and tell the collector only that the finding was refused.
- A new evaluation suite, or a corrected answer, needs a new screen of every finding.
- `outcome` returns a `summary` to share and a `detail` that names tasks. The detail stays with the evaluator. The summary leaves a group with fewer tasks than the curriculum's `minTasks` out of its rates and totals, because they would give away single tasks.
- `outcome` refuses repeated tasks or results, a missing knowledge entry and generations in the wrong order. `unknownExposed` lists exposed names that match no task: check them for spelling.

## Limits

- It trusts the runs and names in the records. The caller supplies every decision about a finding, a rejection above all, only assignments that were really issued, and all findings in the order they were received, which decides who is over the limit.
- Any finding with another value makes an admitted one `contradicted`, even one that nobody has checked. That is the cautious choice. It also lets one collector hold up a finding, so the owner may want to change it.
- Topics are compared by their exact name, and values as text. Two names for one thing hide a contradiction, and `1200 mm` and `1.2 m` look like one.
- Admitted findings aren't yet put into a knowledge generation. `VerifiedMemory` holds repairs only.
- Tests use made-up tasks, findings and keys. They are not evidence for any level.

## Checks and removal

```bash
node --test scripts/intelligence/research-loop.test.mjs
```

To remove it, revert the commit. Nothing imports the module.
