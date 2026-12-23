# Sealed patch verification and owner handoff

SCENO-INT-36 (#616) adds an isolated path to the existing broker. The default
broker runs only a named, controller-defined Node command with a separately
specified public file allowlist. The command receives a bounded, read-only copy
of those regular files. The broker rejects symlinks, hard links, denied paths
and request-level argument changes. Local edits stay in the broker's existing
path policy.

The supported profile uses the installed, owner-controlled Linux Bubblewrap
binary. It creates separate user, mount, process, IPC and network namespaces,
drops capabilities, and starts with an empty environment. It mounts the
project copy, system runtime libraries, a vetted interpreter, minimal devices
and bounded scratch storage. It checks for a running namespace before treating
an exit as evidence. An unavailable backend or failed setup refuses execution.
See the [Bubblewrap manual](https://github.com/containers/bubblewrap/blob/main/bwrap.xml)
for the kernel requirements and flags.

## Independent verification

Call `verifySealedPatch({ repo, startSha, patch, expectedDigest, producedBy,
verifiedBy, oracle, policy, command, publicFiles })`. The owner supplies the
exact starting SHA, patch digest, public projection and fixed verifier command.
The verifier applies the exact patch to a fresh detached worktree. Every
changed file must be covered by the public projection and edit policy. Indexed
patch paths and the verified resulting Git tree are checked independently.

The oracle stays in the verifier process. It commits to the expected nonempty
stdout digest. The isolated process receives the vetted probe and public
inputs. It returns bounded stdout to the verifier for comparison. The receipt
carries the start SHA, patch digest, result tree, public projection hash,
policy hash, oracle commitment, output hash and isolation mode.

The original in-worktree harness remains available for explicitly trusted test
fixtures through `trustedFixture: true`. Broker commands use the legacy
fixture-only diagnostic path only when their controller sets
`trustedFixtureCommands: true`. Trusted-fixture results cannot authorize the
owner handoff.

## Owner approval

`submissionRequest` prepares inert review data. It requires a passing isolated
receipt, an independent human, and separately trusted hashes of both receipt
and approval. The approval binds the exact patch, receipt, branch, title and
expiry. The output gives the owner the expected start SHA and resulting tree.
Submission and any authenticated metadata service stay with the owner.

## Qualification and rollback

Run `node --test scripts/intelligence/controlled-exec.test.mjs`. The cases use
synthetic repositories. They check exact bytes, approval expiry and scope,
identity separation, public-projection restrictions and fail-closed behavior.
The active namespace and projection case runs only where the capability probe
succeeds. Local macOS evidence covers refusal when isolation is unavailable.

Use a trusted checkout, interpreter and verifier policy. The profile bounds
files, scratch, wall time and output. It has no separate CPU or memory cgroup
for executed commands. The verifier checks the declared probe and its exact
result. A separate reviewer remains responsible for broader correctness and
authorization.

For rollback, stop calling the isolated verifier. The module creates no
deployment, PR or persistent namespace. The broker or verification call
removes its temporary files and worktree when it exits normally.
