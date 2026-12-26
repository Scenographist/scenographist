# Bounded multi-agent team (SCENO-INT-31, #611)

`scripts/intelligence/team.mjs` holds the rules a team of specialist agents works under. It decides whether a plan, a lease, a handoff, an external action or a deliverable is allowed, and records why.

It is offline only. It never runs an agent, pushes, opens a pull request, comments, merges or deploys. Time is passed in, never read.

It builds on SCENO-INT-30 (#610, `specialists.mjs`) for routing and review. The demonstrated integration is a single-supervisor local control plane.

## Decomposition and plans (`sceno.intelligence.team-plan/v2`)
- **`decompose(task, roles)`** groups a task's paths by their set of owning roles. It produces one subtask per group, each with the task's `taskClass` (#610's class bars apply per subtask) and its own branch: `agent/<task>/<n>-<roles>`. Paths no role owns form a subtask that routing abstains on, so it goes to a person.
- **`checkPlan(plan, roles, evaluations)`** refuses:
  - unknown fields;
  - unsafe paths;
  - a path in two subtasks;
  - two subtasks on one branch;
  - a branch outside `agent/` or with `..`, spaces or `.lock`;
  - an unknown dependency;
  - a dependency cycle.

  It then routes each subtask with #610's `route` and returns a deterministic order (Kahn's algorithm, ties broken by ID) and the plan digest.

## Claim leases
`LeaseBook` gives one holder per subtask:
- **Claims:** granted only to an agent of the subtask's routed role, never for an abstained subtask, with a TTL of at most one hour.
- **Renewals:** by the holder only, before expiry.
- **Takeover:** another agent may take over only after expiry, and every new lease raises the epoch, including a reclaim after release. Renewals and releases carry the current fence, and backward clock readings are refused.
- **Log:** every operation is logged with a sequence number.

## Dependency handoffs (`sceno.intelligence.handoff/v1`)
`acceptHandoff` accepts a finished subtask only when all of these hold:
- it comes from the current lease holder, at the current epoch;
- it is on the subtask's own branch, with a head SHA and patch digest;
- #610's `checkReviews` accepted **this patch on this base**.

`canStart` lets a dependent start only once every dependency has an accepted handoff.

## External permission broker (`sceno.intelligence.broker-decision/v1`)
`PermissionBroker.decide` is the only route from an agent to anything outside its sandbox.
- **Always refused, even with an approval:** `merge`, `deploy`, `spend`, `provision`, `read_secret`, `network`, `train`, `acquire_model`, `close_issue`, `approve_pr` and `edit_ci_gate`.
- **Unknown actions** are refused.
- **Push, draft PR and comment** need all of these:
  - the requester holds the subtask's lease;
  - for push and PR, the target is the subtask's own branch;
  - an approval (`sceno.intelligence.human-approval/v1`) for the exact request digest (action, repository, issue, run, plan, subtask, lease epoch, target, payload digest, draft mode, agent);
  - the approver is a listed human and not the requester;
  - the approval is unexpired and unused;
  - for a PR, the approved request specifies draft mode; for a comment, the target is the claimed issue.
- Each approval is single use. Every decision is logged with its approval digest.

The broker decides; it does not perform the action. Whoever performs it (a person, or a future tool) must check the broker's record first.

## Adversarial collaboration (`sceno.intelligence.challenge/v1`)
`acceptDeliverable` needs two things:
- #610's independent review accepted the exact patch;
- at least one valid challenge.

A valid challenge comes from a role and an identity other than the author's, targets this patch digest, and carries an evidence digest. A reproduced challenge blocks acceptance; a clean challenge does not outweigh it. A fixed patch needs a new review and a new challenge.

## Evidence
Run with:

```bash
node --test scripts/intelligence/team.test.mjs scripts/intelligence/team-store.test.mjs
```

`team-store.test.mjs` covers restarts, damaged state, failed saves and six supervisor processes racing for one subtask. In `team.test.mjs`, a fixture plan splits one task across geometry, audio and security, with audio depending on geometry. The tests cover:
- decomposition and plan refusals;
- leases;
- handoffs;
- broker refusals and grants;
- adversarial acceptance;
- a simulated run in which nothing outside the broker is granted.

## Limitations
- Evaluations are fixtures until #609, so routes prove the rules, not any agent's skill.
- The process owner configures the roster, trusted review source and authenticated approval-digest source. The adapter hashes the exact outgoing bytes and enforces the broker decision.
- Decomposition groups by path ownership only. It does not infer semantic dependencies; the planner adds `dependsOn`.
- Path disjointness is checked on exact paths. Generated files or shared lockfiles that several subtasks would touch need a single owner subtask.
- This module runs no agent. [agent-session.md](agent-session.md) runs one claimed subtask, with fixture models only.

## Failure handling and rollback
- Every refusal returns a code and detail; nothing is granted by default.
- An expired lease stops handoffs and broker grants for its old holder.
- Rollback: revert the PR. It adds files under `scripts/intelligence/` and `docs/intelligence/` only.


## Supervisor integration

Register one plan per repository issue and allocate its checked branch names
in separate worktrees. Plans on the same repository cannot reserve overlapping
paths or Git refs. The owner registers, invalidates and retires plans. Bind agent
calls to a trusted identity before handing off to the coordinator.

A trusted review snapshot binds the author, branch, base, head, patch, lease
epoch and changed paths. Invalidation fences outstanding dependent leases and
removes downstream handoffs. Their branches need new independent snapshots.

The supervisor may call allocateWorktree with a current lease fence and a
trusted local repository root. It creates a fresh branch in a separate Git
worktree at the plan base, refuses an existing branch, and returns the worktree
and its cleanup handle to the supervisor. External actions belong to the
caller. TeamCoordinator alone keeps lease state and used approvals in one
process: after a restart it would grant a used approval again if the same run
ID were registered. Use TeamStore, below, for anything that outlives a process.

## Durable state

`scripts/intelligence/team-store.mjs` keeps the coordinator's state in one local directory, as `sceno.intelligence.team-state/v1`.

- **Use:** `new TeamStore(directory, { roster, reviewOf, isApproved })`. Call `create()` once per directory. The other methods are TeamCoordinator's, with the same arguments and results.
- **Every operation** takes a lock, loads the state, decides, saves and only then returns. If the save fails, the call throws and nothing is granted.
- **A restart keeps** plans, leases, lease epochs, the last clock reading, accepted handoffs, used run IDs, and each used approval with the request it covered. The operation log is not saved.
- **Several supervisors** on one machine can share the directory. A call made while another holds the lock waits up to two seconds, then throws `store-busy` and can be retried.
- **The roster is read again** at each operation. An agent that left it, or changed role, loses its lease.
- **`checkpoint`** is an optional `FileCheckpoint` outside the directory. With it, an older copy put back is refused as `store-restored`; without it, an approval used since that copy could be used again. [supervisor.md](supervisor.md) always sets it. To start using one on an existing directory, retire its runs and create a new one.
- **`isApproved`** always comes from the store's owner. A registration can't supply its own.

| Code | Meaning and recovery |
| --- | --- |
| `no-state` | The file is missing. Restore it from a backup. Calling `create()` starts empty and forgets used approvals, so every run then needs a new run ID. |
| `invalid-state` | The file is damaged, too large or a link. Recover as for `no-state`. |
| `state-unreadable` | The new state couldn't be read back, for example because a path holds an invisible character. Nothing was written. |
| `store-busy` | Another supervisor held the lock for more than two seconds, or one crashed. After a crash, confirm it has stopped, then remove the empty `team.lock` directory. |
| `state-full` | The state would pass 8 MiB. Retire finished runs. |

If a call throws after the file was replaced, the decision may already be saved. An approval is then used up without its action being done; ask for a new one.

The directory belongs to the supervisor, out of the agents' reach. The stored digest finds damage. It doesn't stop someone who can write the file. An older copy put back is refused only with a checkpoint. The lock is for one machine's local disk, not a network drive.
