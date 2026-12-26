# Running the hidden acceptance suite (#576)

Twelve faults and twelve valid equivalents, prepared by someone who did not write the product, checked by someone who has not seen the answers. The grader exists (`gradeBlindJourney` in `shared/acceptance/journey-evidence.ts`). The suite does not. `scripts/intelligence/blind-suite.ts` does the bookkeeping of each step, described under [Commands](#commands). Until a reviewer runs these steps, the hidden-suite criterion in #576 stays open. The 24 cases in the repository's test are public, so they never count.

## Who does what

| Role | Does | Must not |
| --- | --- | --- |
| **Reviewer** | Writes the cases and the key, holds the key, grades | Have written or reviewed the code under test, or use a model that is being evaluated |
| **Runner** | Runs the product's checks on the 24 inputs, submits results | See the key, the pairs or the fault names before submitting |
| **Owner** | Names both people, holds the commitment, decides what a failure means | Change the key after the commitment |

The two people must be different. The grader compares only the names it is given, so the owner has to make sure of this.

## 1. Prepare the cases (reviewer)

Start from a frozen revision B of the synthetic exhibition. Use no customer work. For each family write one input with the fault and one that looks unusual but is correct.

| Family | Fault | Valid equivalent |
| --- | --- | --- |
| Units | Lengths labelled in the wrong unit | The same lengths, correctly converted |
| Parent transforms | A child moved because its parent's transform was dropped or applied twice | The same world position through a different parent |
| Quaternion sign | A changed rotation | `q` and `−q`, the same rotation |
| Object identity | Two objects with swapped or new ids | The same objects listed in another order |
| Muted cues | Mute also removes the visible equivalent | Muted, with the visible equivalent shown |
| Stale approval | An approval of A shown on B | An approval of exactly B |
| Mixed archives | Files from A and B in one package | The same files of B, packed in another order |

#576 names these seven. The reviewer chooses five more and does not tell the runner which. Do not reuse the names or values in the public test.

**Every case includes the reference it is judged against**, for example the intended revision B. A moved object is a fault only compared with what was intended.

Give each case an opaque random id. Give each family a **random id of at least 22 characters** instead of its name, and keep the list of names with the key. The commitment is a plain hash: with guessable family names, a runner could try the possible keys until one matches.

## 2. Fix the checks, then commit (owner, then reviewer)

Before the commitment, the owner writes down one command for each type of input, and exactly which result counts as `detect` and which as `accept`. The owner also fixes the exact build (frontend and API commit, configuration, browser and receiver versions) and lists the SHA-256 of every program and script that a check names. Otherwise the product or a check could be changed to suit the inputs. The reviewer confirms that every case has a type on that list. If a type has no check in the product, record that gap and stop: the grader needs all 24 cases.

1. Write the key: `{ version: 1, reviewer, cases: [{ id, input, family, expected }] }`, 24 cases, `input` being the SHA-256 of the case's bytes and `expected` either `detect` or `accept`.
2. Compute the commitment with `hashRecord(key)` and send **only that** to the owner, dated.
3. Keep the key and names out of the repository, CI, issues and any model's context.
4. Give the runner the 24 inputs with their references and ids, in random order.

## 3. Run (runner)

1. Use the build in the owner's record. Any other is refused.
2. Run each input once with the command fixed for its type, against its reference. Record `detect` or `accept` by the written rule. Do not choose or change a check after seeing an input.
3. Keep the first result. If a run breaks for an unrelated reason, record that and the retry. Never replace the first result.
4. Give the submission **and the log of attempts** to the reviewer only, and delete your copies. Both hold every answer you got.
5. Submit all 24. A case that could not run cannot be left out: the grader needs 24. Stop, and report the suite as not run.

## 4. Grade (reviewer)

Run `gradeBlindJourney(runner, submission, key, commitment)`, taking the commitment from the owner's copy.

- **Pass:** all 24 are right. #576 requires every intended detection and every equivalent accepted.
- **Anything else is a fail.** Publish the build and the count of missed faults and refused equivalents. Do not publish names, inputs, the key **or the ids of wrong cases**: with the submission, those ids give every answer.

## 5. Afterwards

- **A graded suite is used up, whatever the result.** After a pass the submission is the key. After a fail, the published counts and the submission still give many answers: with no valid input refused, every `detect` was right.
- For the next run, fix the fault from a new public example. Then the reviewer writes **24 new cases**, with a new commitment, and someone who has not run a suite before runs them. Replacing only the pair that failed would show which one it was.
- The same holds if anyone who works on the product has seen a case, the submission or the log.
- The result holds for that build only. It expires when the build, the configuration or a receiver changes.
- Record it in the evidence register as `docs/second-revision-acceptance.md` describes, with fixture, revision, build, expected and observed.

## Commands

`node --import tsx scripts/intelligence/blind-suite.ts <step>`, one step per person. No step overwrites a file.

| Step | Who | What it does |
| --- | --- | --- |
| `seal` | Reviewer | Refuses a folder inside a repository, also through a link, and an input that is the same file as its reference. Takes 12 families with a fault, a valid input and a reference. Writes the key and names to a private folder, and the 24 inputs under random ids to a folder for the runner. Prints the commitment. |
| `commit` | Owner | Records the commitment, the runner's package, the build and the fixed checks, with the date. Refuses a type without a check, and one person in both roles. |
| `run` | Runner | Runs the fixed command once per input. The exit code decides. A run that breaks is logged and tried once more. Another build, or a changed or unlisted check file, is refused. The command gets no settings from the runner's shell. If any case has no answer, nothing is submitted. |
| `grade` | Reviewer | Refuses a changed key, package or check, and family ids that are not the 32 random hex digits of `seal`. `--out` has only counts and the build, and can be published. `--wrong` has the ids of wrong cases, and stays with the reviewer. |

A check in `checks.json` has a command that starts with the full path of its program and has `{input}` and `{reference}`, `files` with the SHA-256 of each file that the command names, and the exit codes that mean `detect` and `accept`. A check whose answer is not an exit code needs a small wrapper, which the owner fixes before the commitment. **Files that a script loads by itself are not checked.** List them too, or use one bundled file.

`seal` prints `visiblePairs`. A family whose type and reference no other family shares gives its pair away, and a runner who knows the pair knows that one of the two is a fault. Aim for 0.

The commands can't tell whether two ids are two people, whether the runner saw the key, or whether the build in the record is the one that ran. The dates come from the computers used.

## Still open in #576

The owner must name a reviewer and a runner. The concurrency check on the real system, and queue, setup, memory and cost measurements (#487), are separate from this suite.
