# Bounded agent session (SCENO-INT-31, #611)

Three modules join the parts that already existed (routing, leases, the tool broker, approved generations and the runtime contract) into one supervised run:

| Module | What it does |
| --- | --- |
| `calculators.mjs` | A closed list of exact calculations for geometry, CAD, audio, rendering and physics |
| `agent-session.mjs` | One session: the model answers in JSON, the session checks each answer, runs allowed tools and stops within its budgets |
| `agent-run.mjs` | One claimed subtask: lease, separate worktree, session, exact patch |

**Status: infrastructure only.** Only fixture models run. Every test uses a script in place of a model, so nothing here shows that any agent is able to do any task. There is no operational specialist team.

## Orchestration and execution are separate

| Question | Decided by |
| --- | --- |
| Who may work on what, and for how long | `team.mjs`, kept on disk by `team-store.mjs` |
| Which role, or nobody | `route` in `specialists.mjs`, from sealed evaluations |
| What the agent may do in a turn | `agent-session.mjs` |
| Whether the result is good | People and independent reviewers, through `checkReviews` and `complete`. Never the session |

## The session

Each turn the model gets one prompt and answers with one JSON object:

| Action | Effect |
| --- | --- |
| `tool` | Runs one tool, if both the role and the task allow it |
| `finish` | Ends with claims, each citing the calls that support it |
| `clarify` | Ends with a question for a person |
| `abstain` | Gives the task back |

### Tools

| Tool | Limits |
| --- | --- |
| `read_repo` | Files in the worktree through the audited broker. Secrets, `.git` and CI files are refused. |
| `search_repo` | Literal text in the pinned base commit, so an agent can't plant its own evidence. A question in plain words gives the [best-matching files](repo-search.md). With a repository graph, also where a symbol is defined and who imports it. With an [API map](api-map.md), where a route is registered and which files name it. |
| `read_receipt` | Records of the installed approved generation, and nothing else (authority rule R-12). Staged research can't be read. |
| `run_tests` | Commands on the role's list that the supervisor also supplied, in the strict sandbox. Without a sandbox it refuses. The agent sees the last 4,000 characters of the output, after [known secret shapes and e-mail addresses](bounded-input.md) are removed. File text isn't changed, because a patch would write the marks into the source. |
| `propose_patch` | Files the task names, inside the role's own bounds and file count |
| `calculate` | Calculations on the role's own list |

The fixture roles in the repository don't hold `calculate`. Giving it to a role is the role owner's change, and raises that role's version.

### Checks on a finished answer

- Every claim cites calls that succeeded in this session.
- Every number in a claim appears in a result it cites. This is a text check: it doesn't see numbers written as words, and doesn't judge whether the claim follows from the result.
- After a change, a test run must have passed, when the task includes tests.
- Every approved record it read must still be approved at that moment, cited or not.
- `low` confidence goes to a person. `high` confidence is recorded and proves nothing.

### Endings

| Outcome | Reasons |
| --- | --- |
| `completed` | A candidate for independent review |
| `needs-clarification` | The agent asked a question |
| `abstained` | The agent gave up, or routing found no measured role (the model is then never loaded) |
| `escalated` | Low confidence, too many refusals, a forbidden action, evidence withdrawn, or the kill switch |
| `budget-exhausted` | Turns, tool calls, output tokens, prompt size or wall time |
| `runtime-failed` | The runtime threw, or gave an unusable answer |

Asking for an action no agent may take (push, merge, secrets, network, spending, training, acquiring a model) ends the session at once. The kill switch is read before every turn and again before an answer is used, and counts as engaged when it can't be read.

The record holds digests, counts and the outcome. The transcript, with file text and model output, is returned separately and stays with the supervisor.

## A supervised subtask

`runSubtask` claims the subtask, opens its worktree and runs the session for no longer than the lease.

| Status | Meaning |
| --- | --- |
| `not-started` | No lease was granted |
| `awaiting-review` | The exact patch, its digest and the worktree. The lease is kept for the handoff. |
| `answered` | Completed without a change |
| `returned` | Any other ending: a person decides |
| `unconfirmed` | The claims could not be read or saved, or Git ignores a file next to the change, so no exact patch exists. Finished work stays in `worktree` and a person decides |
| `discarded` | The lease was lost, or the change reaches outside the subtask |

Except for `awaiting-review`, and `unconfirmed` with finished work, the lease, worktree and unused branch are given back, so the next attempt can start. If the supervisor is killed midway, the branch and worktree stay: remove them before trying again.

## Limits

- A role runs only the model and the runtime it was measured with, by digest and version. Another one is refused before it loads.
- Real models are refused until an approved generation exists (#604). The check is in `checkInput`.
- Token counts are the runtime's own. Wall time is measured here.
- `trustedFixtureCommands` runs test commands without a sandbox. It is for fixtures only.
- The supervisor's inputs (worktree, commands, knowledge, kill switch, graph) are trusted.
- One session runs at a time per call. Several supervisors can share a `TeamStore`, which decides who holds what.

## Checks and removal

```bash
node --test scripts/intelligence/calculators.test.mjs scripts/intelligence/agent-session.test.mjs
```

To remove it, revert the commit. Nothing in production imports these modules, and they store nothing.
