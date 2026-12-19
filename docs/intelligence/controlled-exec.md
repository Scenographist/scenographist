# Controlled local execution and patch verification (SCENO-INT-36, #616)

`scripts/intelligence/controlled-exec.mjs` lets a local agent work on a change under control. An independent verifier then checks the agent's exact patch against a sealed oracle. Submission needs a human approval of those exact bytes.

It has no npm dependencies. It never pushes, opens a pull request, calls GitHub or uses a token.

The contract is `sceno.intelligence.controlled-exec/v1`, provisional until #583. The roles `agent`, `verifier` and human `approver` are provisional until the SCENO-INT-02 authority matrix (#582) defines identities.

## 1. Sandbox and tool broker (`createBroker`)

The agent works in a detached git worktree at the immutable starting SHA. Each action is a broker request: `read`, `write`, `list` or `run`. Unknown tools and unexpected arguments are denied.

- **Paths:**
  - Relative only. No `.`, `..`, empty segments, NUL or backslash.
  - No component may be a symlink; nothing is followed.
  - Reads are limited to 1 MiB.
- **Always denied:** `.git`, `.github/**`, `.env*`, `.dev.vars*`, keys and certificates, `node_modules`, and `package.json` and lockfiles, since dependency changes need a person. The policy adds its own denies.
- **Writes** must also match the policy's `write` globs.
- **Commands:**
  - Only names in the policy, each with a fixed absolute `argv`, run without a shell. The agent cannot pass arguments.
  - The environment is replaced by `PATH`, `HOME` (a private temporary directory), `LANG`, `TZ`, `CI` and `NO_COLOR`. No tokens or proxies are inherited.
  - There is a timeout (SIGKILL) and output is capped at 256 KiB.
- **Network:** `network: {mode: "none", require}`. Commands run under `unshare --net --map-root-user`, a fresh network namespace with no interfaces up, where the host allows unprivileged user namespaces.
  - If it does not, and `require` is true, the command is **refused**.
  - If `require` is false, it runs and the result says `network: "not-enforced"`. It never claims isolation it did not have.
- **Audit:** every decision is appended to a SHA-256 hash-chained log, with the sequence number, time, identity, tool, argument summary, decision and reason. Written content is recorded as its digest and size, never as text. `verifyAudit` returns the first broken entry.

## 2. Exact patch and sealed oracle (`patchOf`, `verifyPatch`)

- **The patch** is `git diff --cached --binary --full-index --no-renames <startSha>` after `git add -A`, run with system and global git configuration, hooks, fsmonitor and external diff drivers disabled. Its SHA-256 is the patch digest.
- **The verifier** must be a different identity from the producer. It refuses:
  - bytes that do not match the expected digest;
  - any touched path that is denied or not writable;
  - a path that is part of the sealed oracle;
  - any new symlink or submodule;
  - a patch that does not apply at the start SHA.
- **Verification run:**
  1. Apply the patch in a **fresh worktree at the start SHA** and record `git write-tree` as `resultTree`.
  2. Only then write the oracle files, which never exist in the agent's sandbox.
  3. Run the oracle command under the same environment, timeout and network rules.
- **The receipt** binds the start SHA, patch digest, touched files, result tree, oracle digest, command, exit code, network status and output digest. The outcome is `pass`, `fail`, `timeout` or `refused` with a reason.

## 3. Human-approved submission (`submissionRequest`)

A submission is `ready` only when all of the following hold:
- the receipt passed;
- the approval is closed, `role: "human"`, by someone who is neither producer nor verifier;
- it names this patch digest and this receipt digest;
- it is valid now and lasts at most 7 days;
- the branch is `agent/<name>`;
- the title is plain.

The result is a list of commands for the person to run: check the patch digest, create a worktree at the start SHA, apply, check that the tree equals `resultTree`, commit and push. Nothing is executed.

## Tests

`node --test scripts/intelligence/controlled-exec.test.mjs` (8 tests) builds a temporary git repository in which `add()` has a bug that the visible test misses and the sealed oracle catches. It checks:

- **Broker denials:** 13 cases.
- **The audit chain:** a forged decision and a dropped entry are both detected.
- **Commands:** a scrubbed environment (keys only `CI, HOME, LANG, NO_COLOR, PATH, TZ` while the parent has `GITHUB_TOKEN` and `HTTPS_PROXY`), a timeout and truncation.
- **Network:** an outbound connection inside the sandbox fails with `ENETUNREACH`. This test is skipped with a stated reason where namespaces are unavailable. When isolation is required but unavailable, commands are refused.
- **Oracle outcomes:** the fix passes, and the verifier's `resultTree` equals the agent's own tree. A cosmetic patch that passes the visible test fails the sealed oracle.
- **Verification denials:** a flipped byte, self-verification, a direct CI edit, a dependency edit, an oracle-path edit, a symlink, a patch from another commit, a non-SHA start and a non-policy oracle command.
- **Submission:** the ready case leaves the repository's refs unchanged. It is refused for self-approval (by the agent or the verifier), a non-human role, a different patch or receipt, outside the time window, an approval over 7 days, `main` as branch, a title with shell characters, a failed outcome and extra fields.

## Dependencies not yet bound

- **SCENO-INT-02 (#582):** real identities, and which identities may hold each role.
- **SCENO-INT-17 (#597):** the twelve CI24 adversarial qualification tests are **not** implemented here.
- **SCENO-INT-29 (#609):** this branch is stacked on it and uses its canonical digest. A sealed-eval task could name an oracle by `oracleDigest`; wiring that link is follow-up work once both land.
- **#583:** shared schema names.

## Limitations

- **Containment is limited.** The sandbox is a broker over a worktree plus, where available, a network namespace. It is not a container or seccomp jail.
  - A permitted command (for example a test runner) runs with the user's file permissions. It could read files outside the worktree that the user can read.
  - The guarantees are about what the **agent can request** and what the **verifier accepts**. Arbitrary code run by an allowed command is not contained beyond the network namespace, the scrubbed environment and the timeout.
  - Stronger containment (a rootless container, a read-only bind of the start tree, seccomp) needs owner approval for new infrastructure.
- **CI may not isolate.** GitHub's Ubuntu 24.04 runners may restrict unprivileged user namespaces. There the network test is skipped and policies with `require: true` refuse commands.
- **Denied paths are judged by git.** Denial uses the paths git reports for the patch. Content inside allowed paths, such as a test that reads environment variables, is judged by the oracle and the reviewer, not by the broker.
- **Approvals are not authenticated.** An approval record is data. Binding it to an authenticated human identity (for example a signed comment) is SCENO-INT-02's job.

## Failure handling and rollback

- Every refusal returns a reason, and partial work is discarded.
- Worktrees and temporary home directories are removed in `finally` blocks, and the tests leave no temporary directories.
- Nothing is pushed, and refs are unchanged.
- To roll back, revert the PR. It is self-contained, its tests run under the shared `node --test scripts/intelligence/*.test.mjs` step, and no production code imports it.
