# Controlled local execution and patch verification (SCENO-INT-36, #616)

`scripts/intelligence/controlled-exec.mjs` lets a local agent work on a change under control. An independent verifier then checks the agent's exact patch against a sealed oracle. Submission needs a human approval of those exact bytes.

It has no npm dependencies. It never pushes, opens a pull request, calls GitHub or uses a token.

The contract is `sceno.intelligence.controlled-exec/v1`, provisional until #583. The roles `agent`, `verifier` and human `approver` are provisional until the SCENO-INT-02 authority matrix (#582) defines identities.

## Broker and sealed execution

See [isolated verification](isolated-verification.md) for the current broker,
sealed patch verification and owner approval contracts. The default broker
accepts fixed, named commands. Its strict subprocess path requires both
filesystem and network isolation and executes from a read-only public file
projection. Edits remain governed by the path policy and audit chain.

`patchOf` produces binary-safe Git patch bytes and their SHA-256.
`verifySealedPatch` verifies those exact bytes at the pinned start SHA, checks
the resulting tree, and compares bounded output against a digest held by the
independent verifier. The legacy `verifyPatch` harness is limited to explicitly
trusted fixtures because its test files are visible to its subprocess.

`submissionRequest` accepts a passing isolated receipt and hashes obtained
from a trusted owner workflow. It returns review data for the approved patch,
branch and title. Authentication and submission are owner operations.

## Tests

`node --test scripts/intelligence/controlled-exec.test.mjs` exercises the
permission broker, audit chain, fixed command limits, exact patch checks and
owner approval using synthetic local repositories. The Linux namespace and
projection controls run only when the strict backend starts. Otherwise the
suite checks refusal and records the unavailable observation.

An authenticated owner approval service and CI24 qualification are tracked
separately. Ordinary local fallback commands are restricted to trusted
fixture diagnostics.

## Failure handling and rollback

- Every refusal returns a reason, and partial work is discarded.
- Worktrees and temporary home directories are removed in `finally` blocks, and the tests leave no temporary directories.
- Nothing is pushed, and refs are unchanged.
- To roll back, revert the PR. It is self-contained, its tests run under the shared `node --test scripts/intelligence/*.test.mjs` step, and no production code imports it.
