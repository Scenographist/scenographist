# Running a restore: maintenance Worker and runner (#548)

**Status: built and rehearsed locally with synthetic data. Switched off, never deployed.**
Nothing here authorizes a deployment or a real restore. What a restore does is in
[project-restore-rehearsal.md](project-restore-rehearsal.md).

## The parts

| Part | What it does | Why it is safe to have |
| --- | --- | --- |
| `worker/maintenance/index.ts` | Reads the withdrawal record and scene coordinators from the live objects, and raises the highest revision of restored scenes | Refuses everything unless `RESTORE_READS` is `"on"` and the token matches. The raise also needs `RESTORE_RAISES`, and can never lower a number |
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
- **The copy is the backup, unchanged.** It holds when a scene is not at the revision the backup has.
- **The copy has the Worker's schema.** `migration` names the last migration the Worker was built with.
  Another one in the copy holds the restore: apply the missing migrations to the copy first, or use the matching Worker.
- **Two more people's answers are required:** `signInsCheckedBy` (passwords and Google links changed
  since the backup) and `plansCheckedBy` (every plan compared with Stripe).
- **Files of an account or project that the copy does not have** are named, and held for a decision by hand.
- **Coordinators are raised before anything else changes,** and the live records are read again at the
  end. A run that stops leaves a number that is too high, which is safe.
- **Something in Recently deleted does not come back live.** See [below](#recently-deleted).
- **One account at a time is possible only in an isolated copy** from which the other
  accounts were removed first. The live objects of other accounts are not read or changed.
- **`ready-to-open` is not opening.** A named person opens.
- **`stopped` means changed but not as planned.** Start again from the backup in an empty
  target. Continuing on the changed copy is refused.

## Recently deleted

A project or scene in Recently deleted (#353, migration 0041) has no entry in the withdrawal
record until it is deleted for good, because the person can still undo it. A backup from before
the deletion has it live, with its review links and project tokens working.

- **The replaced database can be read** (`LIVE_DB`): a person confirms that it was never put
  back by Time Travel, in `replacedDatabaseCheckedBy`. The runner then names each such item and holds.
  In the closed copy, set its `deleted_at` (for a scene also `deleted_with_project`) to the values
  in the replaced database, then run again. Its owner can still undo the deletion after opening.
- **It cannot be read:** the runner holds until `recentlyDeletedCheckedBy` names, for each account,
  the person who settled it. That name does not release an item that is known to be deleted.
- **D1 Time Travel was used:** it restores in place, so the replaced database no longer exists.
  Leave `LIVE_DB` out. The runner also asks for the person when `LIVE_DB` shows nothing later
  than the backup, and holds when a scene is missing there without a recorded deletion. It
  cannot notice a database put back to a moment after the backup.
- **The backup is older than migration 0041:** apply the migrations to the copy first.

## Before the owner turns it on

1. Release the withdrawal record in stages: [withdrawal-record-rollout.md](withdrawal-record-rollout.md).
   A coordinator older than this change does not say whether it registered, and is refused.
2. Approve the maintenance Worker, its name and how it is reached. A route behind Cloudflare
   Access is the safest choice. It has none today.
3. Create a token of at least 32 random characters. Store its SHA-256 as the secret
   `MAINTENANCE_TOKEN_SHA256`. The token itself is never stored.
4. Replace the placeholder ids. `script_name` names the Worker whose objects are read.
5. Rehearse on staging. Allow another target in the runner only after that, in a reviewed change.

Afterwards set `RESTORE_READS` and `RESTORE_RAISES` to `"off"`, or delete this Worker. It owns no objects, so
deleting it loses nothing.
**Do not add a class or a migration to it**: it must only ever borrow the main Worker's.
The database binding can technically write. Cloudflare has no read-only binding for D1; this
code only runs two `SELECT`s.
