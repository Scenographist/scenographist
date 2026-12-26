# Releasing the withdrawal record in stages (#548)

**Status: prepared, not run. Every deploy below needs the owner's approval.**
What the record does is in [withdrawal-record.md](withdrawal-record.md). General deploy
rules are in [deployment.md](deployment.md).

## Why stages

The release that adds Durable Object migration `v3` is a one-way step.

- [You cannot roll back](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/#bindings)
  to any version from before it.
- It [cannot be uploaded as a version or released gradually](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/with-durable-objects/#durable-object-class-lifecycle-changes).
  It reaches everyone at once, through a full deploy.
- Cloudflare advises releasing such a change separately from other code.

So the first release adds the class and changes nothing people can notice. Recording is
turned on later, and that step can be undone.

## Before stage 1

- [ ] The current release has run without problems for at least a day. After stage 1 it is
      no longer there to go back to.
- [ ] Every D1 migration in the release is applied, and the change after it has been tried
      on staging.
- [ ] The release contains as little else as possible. Anything else in it can only be
      fixed forward.
- [ ] `WITHDRAWAL_RECORD` is `"off"` in the environment being deployed.
- [ ] The current version id, a D1 bookmark and the time are written down.
- [ ] Someone can deploy a fix during the next hours.

## Stages

| | Do | Continue when | If it goes wrong |
| --- | --- | --- | --- |
| 1 | Deploy to staging with recording off | Smoke test passes. Deleting a file, a scene and a chat works. Revoking a link and a token works | Fix forward |
| 2 | Turn recording on in staging, in a separate release | After the next hourly run (minute 17), `coverage` has a `since`. A deletion adds a confirmed entry | Set it to `"off"` |
| 3 | Rehearse a restore on staging: [staging-restore-handoff.md](staging-restore-handoff.md) | `reopenProblems` returns nothing | Production waits |
| 4 | Deploy to production with recording off | As stage 1, on a test account. Error rate is normal for a day | **Fix forward.** Going back to an earlier version is not possible |
| 5 | Turn recording on in production, in a separate release | As stage 2 | Set it to `"off"`. Deletions work as before and what was recorded stays |

Write down the time of stages 2 and 5. A restore can only use a backup taken after
`coverage.since`, and also after the release that keeps the highest scene revision.

## What to watch after stages 2 and 5

- **503 on deletions or on re-uploading a deleted file.** The record could not be reached,
  so nothing was deleted. The same for the first edit of a scene. A few are harmless; if they continue, set recording to `"off"`.
- **`Revocation not recorded yet` in the logs.** The revocation itself worked. The hourly
  run records it.
- **`coverage.last` older than two hours.** The hourly run is failing. After two days
  `since` starts again, and earlier backups can no longer be used.

## Do not

- Remove the class, the binding or the `v3` entry. Removing the class deletes the record.
- Turn recording off and on again between two hourly runs without writing it down.
  `coverage` does not show that gap.
- Rewind a live record or scene coordinator with Cloudflare's point-in-time recovery, or
  read a copy of one, as part of a database restore. The record is only useful because it
  is newer than the database. A test fails if Worker code starts using that recovery.

## Decisions the owner has to make first

1. Approve stage 4 as a step that cannot be undone.
2. Accept 90 days as the time entries are kept, which is also the oldest backup that can
   be restored.
3. Name who watches stages 1, 2, 4 and 5, and who can deploy a fix.
