# Project media release and recovery fixtures

The isolated policy code in `worker/services/project-media-policy.ts` runs before a caller exposes search results, thumbnails, range reads, derivatives, collection entries or packages. Callers must supply the trusted project grant, source version, current verifier identity and private approval records. Reviewers require a grant pinned to the take. The original asset must have a clean verdict for its exact digest and version. Approval is scoped to purpose, audience and venue. A negative decision holds that use, and a refresh does not change the approval.

The staging port writes bounded bytes to a private quarantine namespace using the project, source, revision and digest. The storage path stays internal. The verifier checks the exact bytes and reports its identity, verdict and detected media type. Missing, unknown or timed-out verifiers withhold release. The tests supply a synthetic scanner. See [OWASP file-upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html).

## Persisted owner release

`worker/services/project-media-versions.ts` reserves an immutable version in D1 and uses a conditional R2 write. A repeat with the same bytes and policy can finish interrupted staging. A replacement uses a new revision. The ledger records checksums, byte counts, policy and verifier identities, timestamps and the detected type for releases. The service checks the current project owner through D1 before it can verify, read or revoke a version.

A version can use up to three verification attempts. A lease fences an interrupted worker. A completion applies only to its own unexpired attempt. Revocation prevents a pending completion from releasing the file. A successful verification still needs a supported detected type and the current policy. An outdated release stays withheld under a newer policy. Revocation is idempotent.

The owner readback service checks the caller's private purpose approval and verifies the stored length and digest before returning private bytes. It checks the version again after reading storage to catch concurrent revocation. Bytes already returned to an authorized caller can remain with that caller. The service uses the project Files limit of 25 MiB and buffers a bounded complete object. The service exposes no public URL or scanner binding. Existing upload routes and historical delivery retain their current paths. A rollout needs an approved isolated scanner, reliable private queue scheduling, authoritative purpose approvals, and retention and cleanup for staged objects, including those left after project deletion.

## Recovery rehearsal

`scripts/drills/recovery-fence.ts` consumes a disposable backup manifest and an **independent current** withdrawal history. The history after the backup boundary must be contiguous through the observed watermark. A snapshot digest mismatch, stale evidence or overlapping preparation, validation and approval roles holds reopening. An accepted plan filters deleted media and revoked grants before it advances the project generation. An old attempt stays fenced even if both branches use revision 12.

| Control | Response owner role | Evidence |
| --- | --- | --- |
| Project and take authorization | Platform security | Synthetic owner, editor, reviewer, removed and anonymous decisions. |
| Private intake and exposure | Media operations | Synthetic valid, rejected, missing and timed-out verifier outcomes. |
| Purpose-specific rights withdrawal | Project owner | Approval identity, audience, expiry and withdrawal controls. |
| Restore and queued-work fencing | Recovery lead | Revision 12 to 9 and divergent revision 12 fixture, with deleted media and withdrawn grants excluded. |
| Release approval and loss of operator | Incident lead | A distinct approver and fresh evidence are required. The exercise does not use real operator credentials. |

Run `npm run test:worker -- worker/test/project-media-policy.test.ts worker/test/project-media-versions.test.ts` and `node --import tsx --test scripts/drills/recovery-fence.test.ts`. The tests use local D1, local R2 and synthetic verification. They use no live resources. The checks describe when a plan can reopen. They do not apply a backup, rotate credentials, serve files or dispatch jobs. A staging rehearsal still needs verified D1/R2 consistency, durable independent withdrawal history, a real queue fence and the assigned operators.

The fence is applied to a restored copy, and exercised against the real Worker, in [project-restore-rehearsal.md](project-restore-rehearsal.md).
