# Running a restore: maintenance Worker and runner (#548)

**Status: built and rehearsed locally with synthetic data. Switched off, never deployed.**
Nothing here authorizes a deployment or a real restore. What a restore does is in
[project-restore-rehearsal.md](project-restore-rehearsal.md).

## The parts

| Part | What it does | Why it is safe to have |
| --- | --- | --- |
| `worker/maintenance/index.ts` | Reads the withdrawal record and scene coordinators from the live objects | Changes nothing. Refuses everything unless `RESTORE_READS` is `"on"` and the token matches |
| `deployment/maintenance.wrangler.toml` | Its configuration, with placeholder ids | No address, no schedule, no workflow uses it |
| `scripts/drills/restore-run.ts` | Plans every project, applies, reads back, and says whether a person may open | Refuses any target except `"local"`. Never opens anything |

It has to be a separate Worker: the main one is closed to people during a restore, and
the records must be read from the live objects, not from a copy.

## What the runner guarantees

- **All or nothing before the first change.** If one project is held, no store is touched.
  The projects share one database, so one unanswered question keeps all of them closed.
- **Every project in the copy needs a backup manifest.** An unfinished job, token or admin
  grant that belongs to no restored project is named, and held for a decision by hand.
- **Credits are not restored.** Charges made after the backup come back as credits, and credits
  bought since are missing. The runner holds for every account with a wallet until
  `creditsCheckedBy` names the person who compared it with the provider's and Stripe's records.
- **One account at a time is possible only in an isolated copy** from which the other
  accounts were removed first. The live objects of other accounts are not read or changed.
- **`ready-to-open` is not opening.** A named person opens.
- **`stopped` means changed but not as planned.** Start again from the backup in an empty
  target. Continuing on the changed copy is refused.

## Before the owner turns it on

1. Release the withdrawal record in stages: [withdrawal-record-rollout.md](withdrawal-record-rollout.md).
   A coordinator older than this change does not say whether it registered, and is refused.
2. Approve the maintenance Worker, its name and how it is reached. A route behind Cloudflare
   Access is the safest choice. It has none today.
3. Create a token of at least 32 random characters. Store its SHA-256 as the secret
   `MAINTENANCE_TOKEN_SHA256`. The token itself is never stored.
4. Replace the placeholder ids. `script_name` names the Worker whose objects are read.
5. Rehearse on staging. Allow another target in the runner only after that, in a reviewed change.

Afterwards set `RESTORE_READS` to `"off"`, or delete this Worker. It owns no objects, so
deleting it loses nothing.
**Do not add a class or a migration to it**: it must only ever borrow the main Worker's.
The database binding can technically write. Cloudflare has no read-only binding for D1; this
code only runs one `SELECT`.
