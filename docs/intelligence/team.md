# Bounded multi-agent team (SCENO-INT-31, #611)

`scripts/intelligence/team.mjs` holds the rules a team of specialist agents works under. It decides whether a plan, a lease, a handoff, an external action or a deliverable is allowed, and records why.

It is offline only. It never runs an agent, pushes, opens a pull request, comments, merges or deploys. Time is passed in, never read.

It builds on SCENO-INT-30 (#610, `specialists.mjs`) for routing and review, and is stacked on that branch. **Draft** until #610 is reviewed, #609 provides real evaluations and #583 publishes the shared schemas.

## Decomposition and plans (`sceno.intelligence.team-plan/v1`)
- **`decompose(task, roles)`** groups a task's paths by their set of owning roles. It produces one subtask per group, each with its own branch: `agent/<task>/<n>-<roles>`. Paths no role owns form a subtask that routing abstains on, so it goes to a person.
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
- **Takeover:** another agent may take over only after expiry, and each takeover raises the lease epoch.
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
  - an approval (`sceno.intelligence.human-approval/v1`) for the exact request digest (action, subtask, target, agent);
  - the approver is a listed human and not the requester;
  - the approval is unexpired and unused;
  - for a PR, it is approved as a draft.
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
node --test scripts/intelligence/team.test.mjs
```

The command runs 8 tests. A fixture plan splits one task across geometry, audio and security, with audio depending on geometry. The tests cover:
- decomposition and plan refusals;
- leases;
- handoffs;
- broker refusals and grants;
- adversarial acceptance;
- a simulated run in which nothing outside the broker is granted.

## Limitations
- Evaluations are fixtures until #609, so routes prove the rules, not any agent's skill.
- Identities and human approvals are labels. Authenticating them, and storing leases and broker logs durably, is out of scope (#582, #599, #600).
- Decomposition groups by path ownership only. It does not infer semantic dependencies; the planner adds `dependsOn`.
- Path disjointness is checked on exact paths. Generated files or shared lockfiles that several subtasks would touch need a single owner subtask.
- No agent runtime exists. SCENO-INT-34 and SCENO-INT-36 (#614, #616) cover local execution.

## Failure handling and rollback
- Every refusal returns a code and detail; nothing is granted by default.
- An expired lease stops handoffs and broker grants for its old holder.
- Rollback: revert the PR. It adds files under `scripts/intelligence/` and `docs/intelligence/` only.
