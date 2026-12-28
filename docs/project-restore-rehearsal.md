# Restoring a project without bringing back deleted media or old access (#548)

**Status: rehearsed locally on synthetic data. No staging or live restore has been
run, and nothing here authorizes one.** The staging steps are in
[staging-restore-handoff.md](staging-restore-handoff.md); the byte-for-byte restore
drill is in [recovery-drills.md](recovery-drills.md).

A backup is older than the project it replaces. Copying it back also brings back
files, scenes, review links and tokens that were removed since, and runs that were
already paid for. The control test shows all of that happening with a plain restore.
It also shows the least visible problem: a scene restored to *different* content
with the *same* revision number accepts an edit made against the old content.

## How a restore reopens

Everything happens while the restored copy is closed to people, tools and queues.

1. **Read the records.** After closing, wait for one hourly run (minute 17). Then
   `readRestoreRecords` (`worker/services/restore-records.ts`) asks the live
   [withdrawal record](withdrawal-record.md) and scene coordinators, and `fromRecords`
   (`scripts/drills/recovery-records.ts`) checks the answers. It holds, naming what is
   missing, if the record has a gap, was not on since before the backup, or has no hourly
   run after closing; if the backup is 90 days old, or older than the release that keeps
   the highest revision; or if a deletion was asked for but never confirmed. A person
   answers that last one, by entry number.
2. **Decide.** `prepareIsolatedRestore` (`scripts/drills/recovery-fence.ts`) needs
   the backup manifest, that history, fresh evidence, and three different people: one
   prepares, one validates, one approves reopening. Otherwise the restore is held.
   A project withdrawn after the backup is never restored.
3. **Plan.** `planReopen` (`scripts/drills/recovery-reopen.ts`) turns that into
   statements and object deletes. It holds, naming what is missing, if the highest
   issued revision is unknown or a kept file is absent or has other bytes.
4. **Apply.** First raise each coordinator to the revision its scene reopens at. Then run
   the statements in one D1 batch, then the object deletes.
5. **Read back.** `reopenProblems` compares the stores with the plan, and the live records are
   read again: a deletion, an edit or a coordinator that is not as planned stops the run. Open only
   when nothing is left. After an interruption, start again from the backup in
   an empty target; a second plan on a changed copy is held.

| What | What the plan does |
| --- | --- |
| Scenes | Numbered one above the highest revision ever issued. The Worker's normal 409 then refuses every older editor. Content and the time of the last edit are unchanged. |
| Projects and scenes in Recently deleted | Nothing. The runner holds until the copy has them there too: [restore-maintenance.md](restore-maintenance.md#recently-deleted). |
| Brief draft | The same, by draft version. A draft discarded since the backup stays discarded. |
| Deleted files, scenes, chats and tasks | Removed again, unless the file was uploaded again later. Any object the manifest does not list is removed too. |
| Revoked review links and tokens | Revoked again. |
| Sessions, sign-in codes, connector refresh tokens | All removed. Signing out leaves no withdrawal record, so none is trusted. Everyone signs in again. |
| Files whose safety check was withdrawn | The check is withdrawn again. If the backup has no check for the file, the file is removed. |
| Changes a connected tool proposed | Rejected. One approved since the backup would otherwise wait for approval again, and could start the same paid run twice. The tool can propose again. |
| Unfinished generation jobs | `blocked`, which cannot be retried, until someone looks up the outcome at the provider. A job proven never sent becomes `interrupted`, which its owner can retry. |
| Unfinished exports | Failed and cancelled. No provider is involved; export again. |

The plan does not change the Worker.

## Results, 23 December 2026

`npx vitest run worker/test/restore-rehearsal.test.ts` on base `f07f69b2`. The backup
is taken at revision 9 and the live project goes on to 12.

| | Restored to 9 | Restored to different content numbered 12 |
| --- | --- | --- |
| Reopened at revision | 13 | 13 |
| Edits based on 9, 10, 11 or 12 | refused (409) | refused (409) |
| Edit held by an open editor | intact; accepted once based on 13 | the same |
| Deleted file, deleted scene | 404 | 404 |
| Revoked review link, revoked token | 410, 401 | 410, 401 |
| Every old queue message again, then old job alarms | no provider call, no file, no change in recorded cost | the same |
| Take saved before the backup | reads the same | reads the same |
| Lost since the backup | 3 scene edits, 1 uploaded file, 1 draft save | the same |
| Jobs left for a person to resolve | 2 | 2 |
| D1 restored / R2 restored / verified, ms | 9 / 15 / 51 | 9 / 13 / 44 |

The times are a few rows and small files in local emulation. **They say nothing about
how long a real restore takes.** Coordinators are not restored: they keep their
storage, as after an in-place restore, and their old alarms were run.

Removing any one rule from the plan made the rehearsal fail (11 of 11 tried).

**Repeated on 25 December 2026** on `7ad4fe66` with the changes of `0acab40b`: 10 of 10
tests pass and both cases reopen at 13. D1 restored / R2 restored / verified: 9 / 13 / 113
and 11 / 16 / 112 ms. The new tests cover a restore interrupted after the database step or
after the file step (it stays closed, and starting again from the backup reopens at 13),
an admin grant that works again, and a record put back together with the backup.

The rehearsal now reads the real record and coordinators instead of a history written by
hand. It also deletes a chat and a task, and deletes a file and uploads it again.

**Repeated on 27 December 2026** with the changes above, on a shared 4-core machine that ran other
tests at the same time. All data is synthetic and local.

| Exercise | Result | Time |
| --- | --- | --- |
| `npx vitest run worker/test/restore-rehearsal.test.ts --reporter=verbose` | 27 of 27 pass | |
| Whole recovery of 10 accounts, 50 scenes, 30 files (in that file, line `RECOVERY`) | Ready to open. Lost: the 20 edits and 10 files made after the backup, nothing else. 0 deleted files back, 0 old edits accepted | D1 14 ms, files 125 ms, reconcile and read back 1,018 ms, 1,157 ms in all |
| `restore-local.ts`: separate processes, one scene, 10 files | Complete, every file with the same SHA-256; a repeat is refused | 38.6 s from the first write until checked |
| The same with `--interrupt-after-d1` | The rerun is refused; a new empty target completes | 115 s for the whole script |
| The same with `--fail-migration` | Nothing of the failed migration stays, in the empty or the restored target | 151 s for the whole script |

**Once more on 28 December 2026,** joined with `main` after the price check (#943): all 27 pass, the ten
accounts were ready to open after 886 ms with the same 20 edits and 10 files lost, and `restore-local.ts`
finished with every file checked 30.7 s after the first write. The other two exercises were not repeated.

**Data loss is everything after the backup.** Nothing here shortens that: how old a backup may be is
the owner's decision. A second restore opens above the first, and an interrupted one above both.

## Not run

| Acceptance item | State |
| --- | --- |
| Isolated staging restore with real D1, R2, queues and coordinators | **Not run.** Needs an approved staging target and an owner. |
| Tabletop: operator unavailable, credentials replaced | **Not run.** Needs people; script below. The offline check only shows that a missing or doubled role holds the restore. |
| Rollback floor and owner per store | **Not assigned.** The owner fills in the table below. |
| Browser editor rejoining after a restore | **Not run here.** The server's refusal and an open socket are covered. |
| Credits (#360) | **Not restored.** The runner holds until a named person has compared each account that has a wallet with the provider's and Stripe's records. No wallet is funded today. |
| One account put back into the live database | **Not built.** One account can be reopened from an isolated copy that holds only that account; moving it into the live database is not covered. |

## Known gaps

- **A lost record cannot be repaired.** If an account's withdrawal record lost its data, that
  account stays held, also for later backups. A person has to rebuild what was deleted.
- **A coordinator put back in time to a number at or above the backup's** is noticed only while
  the database being replaced can still be read.
- **No tool runs this against a real environment yet.** The reader and the runner exist and are
  switched off: [restore-maintenance.md](restore-maintenance.md).
- **The brief draft's highest version, and jobs proven never sent,** are still supplied by
  hand. The draft is in R2, so read it before restoring R2.
- **D1 Time Travel restores the whole database in place**, not one project, and does
  not touch R2. A deleted file returns only if R2 is also restored from a copy. The
  rehearsal restores both.
- **A password or Google link changed after the backup is undone.** The old password works again,
  even if it was stolen. Nothing outside the database records a change, so the runner holds until
  `signInsCheckedBy` names the person who settled it.
- **What was in Recently deleted is known only from the database being replaced.** If it cannot be
  read, a named person settles it for each account.
- **Subscriptions and Stripe events** go back with D1. The runner holds until `plansCheckedBy` names
  the person who compared every account's plan with Stripe. It cannot check that they did.
- **Files outside project folders,** such as generated models, are not compared with the backup.
- **A deleted task without a project comes back** if its account has no project in the copy.
- **Nothing shuts people out by itself.** The runner notices a change made while it ran, and stops.
  It cannot prevent one.
- **Runs started after the backup** have no restored row, so their cost is missing
  from usage figures. Take it from the provider's own records.
- **A review comment, decision or export made after the backup** is lost and is not counted.
- **An editor's open connection** ends with its session: it is closed before it can write or be
  told anything.
- **Admin access is checked, not changed.** The environment stays closed while an admin
  grant of this account that was revoked after the backup works again. A named operator
  revokes it, because the database requires one. Other accounts need their own plan.
- **A record that was put back in time** is noticed when it has had no hourly run since
  closing, is shorter than at the backup, or a coordinator is below the restored scene.
  One account's record rewound on its own, even to just after the backup, is shorter than its
  witness: a second object per account that holds the highest entry seen. If both are rewound
  together it is not noticed. Nothing in the Worker can rewind either, and a test keeps it so.

## Highest revision

Each scene's coordinator keeps the highest revision the scene may have used, in the table
`issued_revision`. A D1 restore does not touch it.

- It is saved **before** the edit reaches D1. If it cannot be saved, the edit fails and
  nothing changes. If the edit then fails, the number is one too high, which is safe.
- It never goes down, and it stays after the scene is deleted for good. Only that number stays.
  While a scene is in [Recently deleted](recently-deleted.md), all of it is kept.
- For a backup older than this release, hold the restore.
- A restore must ask the live coordinator. A
  [database export](https://developers.cloudflare.com/durable-objects/observability/export-database/)
  can miss the latest writes.
- Rewinding a coordinator with Cloudflare's point-in-time recovery rewinds the number too.
- Rolling the Worker back is safe for scenes, but edits and deletions made meanwhile are
  not noted, and a deletion removes the number. After rolling forward, count the release
  date from then.

## No number: never edited, or lost?

Both look the same from the coordinator. So the account's withdrawal record keeps a second
fact: which scenes were edited while recording was on (`edited_scenes`, ids and one time).

- **Order:** the record first, then the coordinator remembers it did so, then the number, then
  the edit. An interruption leaves too much evidence, never too little.
- It is asked once per scene. If the record cannot be reached, that first edit gets a 503 and
  is not saved. Later edits do not depend on it.
- A scene edited before recording was on is added at its next edit. Until then its backup has
  its highest revision, because the backup must be newer than `coverage.since`.

| Coordinator | Record has the scene | Other evidence | Result |
| --- | --- | --- | --- |
| Number at or above every other | either | none against it | Use the number |
| No number | no | no edit since recording began | Never edited: use the backup's |
| No number | yes | | **Held.** Lost, or its first edit was interrupted |
| Number below the backup or the replaced database | either | | **Held.** Lost data or put back in time |
| Remembers registering | no | | **Held.** The record lost data |
| Any | no | the backup has an edit made since recording began | **Held.** The record lost data |

A person can answer the first two held cases with the highest revision from another source,
such as `scene_operations` in the replaced database. It cannot be below any number already
known. The last two have no such answer: a record that lost this list may have lost deletions.

## Tabletop script

Three people, 45 minutes, no real credentials. Write down what happened, not what should have.

1. The person who approves reopening cannot be reached. Who takes over, and who confirms
   they did not also prepare or validate?
2. The deployment token is suspected stolen. Who replaces it, in what order, and what stops
   working meanwhile? Is the old one proven dead before the restore continues?
3. The withdrawal history has a gap of one entry. Who may decide what it was? The restore
   stays held until then.
4. Two jobs are `blocked`. Who looks them up at the provider, and who tells the customer?

| Store | Oldest backup we would accept | Oldest Worker version that reads it | Owner |
| --- | --- | --- | --- |
| D1 | to be decided | to be decided | to be assigned |
| R2 | to be decided | to be decided | to be assigned |
| Coordinators and queues | not restored | to be decided | to be assigned |

## Rollback

The restore plan is a planning module and tests; nothing calls it at runtime. Revert the
commit. For the highest revision, see the last point of that section.
