# Project media release and recovery fixtures

The isolated policy code in `worker/services/project-media-policy.ts` runs before a caller exposes search results, thumbnails, range reads, derivatives, collection entries or packages. Callers must supply the trusted project grant, source version, current verifier identity and private approval records. Reviewers require a grant pinned to the take. The original asset must have a clean verdict for its exact digest and version. Approval is scoped to purpose, audience and venue. A negative decision holds that use, and a refresh does not change the approval.

The staging port writes bounded bytes to a private quarantine namespace with an immutable project/version/digest identity. It returns the version identity and keeps the storage path internal. The verifier port emits only the scoped verdict and identity of the verifier. No scanner, an unknown verifier, invalid bytes, an error or a timeout withholds release. The tests supply a synthetic scanner. A deployment still needs an approved isolated scanner, a private intake queue and a persisted release record that the Worker checks on every delivery. See [OWASP file-upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html).

## Recovery rehearsal

`scripts/drills/recovery-fence.ts` consumes a disposable backup manifest and an **independent current** withdrawal history. The history after the backup boundary must be contiguous through the observed watermark. A snapshot digest mismatch, stale evidence or overlapping preparation, validation and approval roles holds reopening. An accepted plan filters deleted media and revoked grants before it advances the project generation. An old attempt stays fenced even if both branches use revision 12.

| Control | Response owner role | Evidence |
| --- | --- | --- |
| Project and take authorization | Platform security | Synthetic owner, editor, reviewer, removed and anonymous decisions. |
| Private intake and exposure | Media operations | Synthetic valid, rejected, missing and timed-out verifier outcomes. |
| Purpose-specific rights withdrawal | Project owner | Approval identity, audience, expiry and withdrawal controls. |
| Restore and queued-work fencing | Recovery lead | Revision 12 to 9 and divergent revision 12 fixture, with deleted media and withdrawn grants excluded. |
| Release approval and loss of operator | Incident lead | A distinct approver and fresh evidence are required. The exercise does not use real operator credentials. |

Run `npm run test:worker -- worker/test/project-media-policy.test.ts` and `node --import tsx --test scripts/drills/recovery-fence.test.ts`. These tests use no live resources. The checks describe when a plan can reopen. They do not apply a backup, rotate credentials, serve files or dispatch jobs. A staging rehearsal still needs verified D1/R2 consistency, durable independent withdrawal history, a real queue fence and the assigned operators.

The fence is applied to a restored copy, and exercised against the real Worker, in [project-restore-rehearsal.md](project-restore-rehearsal.md).
