# Real task sets for L2 and L3

SCENO-INT-EPIC-11 (#631). How to prepare the tasks that L2 and L3 are measured with. **No set exists, nobody has been asked to write one, and no agent has run a real task.**

[Sealed patch verification](isolated-verification.md) grades one patch against a hidden test. `scripts/intelligence/task-set.mjs` keeps the whole set honest: it is fixed before the first run, and every task in it counts.

## Who does what

| Role | Does | May not |
| --- | --- | --- |
| Author | Writes the task, the hidden test and a solution that passes | Run, grade or review that task |
| Runner | Runs the approved model on each task once | Write, grade or review, or see a hidden test |
| Grader | Holds the hidden tests and runs `verifySealedPatch` | Grade a task that they wrote |
| Reviewer | Reads each passing patch and accepts or refuses it | Be the runner or the task's author |
| Owner | Approves the set, budgets and model before the first run | Take any other part |

A grader may also be the reviewer of a task that someone else wrote. The check compares names, without regard to case. It can't tell whether two names are one person.

**An agent that worked on this code must not write a sealed task.** That includes the sessions that wrote this document, so it proposes no tasks. Public tasks, such as the 36 qualification cases in #1013, are for development and never count.

## What makes a good task

- It is real: it comes from a fault or a request in this repository, not from an exercise.
- It starts at a full commit, before any fix. The fix isn't in the history, an issue, a pull request or the approved knowledge.
- It says what is wanted in the words of the person who wants it, without naming the file to change.
- The hidden test fails at the start commit, passes with the author's solution, and accepts other right solutions.
- It needs no secret, account, payment, live service or personal data.

| Set | Class | Tasks |
| --- | --- | --- |
| L2 | routine | 50 real tasks, from section 10 of the specification. That all of them are routine is [proposed](programme-register.md#decisions-for-the-owner), and this check already assumes it |
| L3 | routine, feature, ci, numerical, cross-file | Not decided. 100 of each is [proposed](programme-register.md#decisions-for-the-owner) |

## Steps

1. Each author keeps the task and hidden test in the grader's private store, never in this public repository. The runner has no access to it.
2. The grader checks that the test fails at the start commit and passes with the solution.
3. The grader writes the set. It holds digests only, so it can be public:

   ```json
   {
     "schema": "sceno.intelligence.task-set/v1", "level": "L2", "sealedAt": "<UTC time>",
     "runner": "<name>", "graders": ["<name>"],
     "tasks": [{ "id": "<name>", "class": "routine", "startSha": "<full commit>", "task": "<SHA-256 of the task>", "oracle": "<oracle commitment>", "author": "<name>" }]
   }
   ```

   A digest of a short or guessable text can be guessed. Put a random line in each task and hidden test.
4. `node scripts/intelligence/task-set.mjs check set.json` prints the digest of the set and the number of tasks in each class.
5. The owner approves that digest: `{ "schema": "sceno.intelligence.task-set-approval/v1", "set": "<digest>", "approvedBy": "<name>", "approvedAt": "<UTC time>" }`, and keeps the approval's own digest.
6. The runner gives each task to the approved model once. The grader grades it and the reviewer reads it.
7. The grader writes one result for **every** task: `{ "id", "outcome", "startedAt", "grader", "receipt", "reviewer", "edited" }`. The outcome is `passed`, `failed`, `unusable` or `not-started`.
8. `node scripts/intelligence/task-set.mjs tally set.json approval.json results.json --approved <digest>` prints how many passed in each class.

The numbers go into a receipt for [the levels](qualification-levels.md). Someone other than its producer reviews that receipt, and the owner accepts it.

## Rules it enforces

- The set can't change after approval, and no task starts before it.
- A missing result, an extra one, or one receipt used twice is refused.
- `unusable` and `not-started` count as not passed. Dropping them afterwards would let a hard task disappear. Allow for some when choosing the size.
- A patch that a person edited counts as not passed.

## What it doesn't do

- It doesn't open the verification receipts. The reviewer must check that each digest belongs to a passing receipt for that task and start commit.
- **It keeps nothing between calls.** A runner could try twice and hand in the better results. The reviewer of the receipt must ask for every results file and the runner's logs.
- One task written twice with other random lines has two digests, and isn't noticed.
- It believes the times it is given.
- It doesn't decide the number of tasks or the pass mark.
- The nine supervised gates of L2 aren't recorded, because the owner still has to name them.
- A set that was run is spent. L5 needs a new one for each round.

## Before starting

The owner has to approve a model and a machine, name people for the four other roles, answer the open L2 and L3 rows, and choose the private store.
