# Migration numbers and order

`deployment/migration-register.json` hands out D1 migration numbers **before** a pull
request merges. `deployment/migration-history.json` records what has merged. Neither
says what a deployed database has: read its `d1_migrations` table for that.

## Taking a number

1. Run `npm run migrations:plan`. It prints who holds each number and the next free one.
2. Add an entry to the register, in the pull request that adds the migration.
3. Name the file exactly as in the entry, then run `npm run history:record`.

Two branches that take the same number now conflict in the register, instead of one
failing after the other merges. CI refuses a migration without an entry, one that uses
another's number, and one that merges before an earlier planned one. Gaps are fine and
are never filled later.

To check open branches as well:

```bash
npm run migrations:plan -- origin/BRANCH_ONE origin/BRANCH_TWO
```

**A pull request that has to go first** takes a new, higher number for the one it
overtakes, or the two swap entries. This is only allowed while neither is on `main`.
A migration on `main` is never renamed or edited: a database may already have it.

## The previous Worker must keep working

Migrations are applied before the Worker that needs them, and going back to the previous
Worker leaves the new schema in place. So for a while the previous Worker runs on it:

- **Allowed:** new tables, new columns that may be empty or have a default, ordinary indexes.
- **Not allowed:** removing or renaming a table or column, changing a column's type,
  requiring a value, a new unique index, check, reference or trigger on what the
  previous Worker already writes, dropping one of its unique indexes (`ON CONFLICT`
  needs it) or triggers, changing a view, or a reference to an existing table without
  `ON DELETE CASCADE` (or `SET NULL` on a column that may be empty), which can stop the
  previous Worker deleting.
- **To remove something,** stop using it in one release, and drop it in a later one.

`scripts/deployment/applied.test.ts` checks this for every migration in the register. When a
break is really acceptable, list it in the entry's `breaksPrevious`, word for word, so that
the reviewer sees it. The check does not see a change of meaning or rewritten data.

## Order on 28 December 2026

| Number | Pull request | Worker deployed before it is applied | Going back to the earlier Worker |
| --- | --- | --- | --- |
| 0041 | on `main`, recently deleted | Lists still work; deleting is refused | **Deleted projects and scenes show again.** Restore or purge them first |
| 0044, 0045 | #960, fleet fixture | Fleet fixture routes fail | Safe |
| 0046 | #977, fleet keys and shares | Fleet fixture routes fail | Safe for the schema; the earlier Worker does not read the new tables |
| 0047 | #791, upload versions | Quarantine sweep fails; uploads fail once scanning is on | Safe |
| 0048 | #943, reservation time | No credit can be reserved, settled or returned; the hourly credit sweep, the admin recovery report and Held credits fail; Settings shows no credits for an account with a balance | Safe |
| 0073 | #1465, credit ledger | Credit balance, history, adjustments and every reservation fail | Safe for the schema; stop paid work first ([credit-lifecycle.md](credit-lifecycle.md)) |
| 0074 | #1323, schedule and notices | Hourly jobs run but log that their record failed; `/api/ready` fails; no notices show | Safe |
| 0075 | #1498, pause switches | Nothing can be paused, and the console page fails | Safe, but the older Worker ignores every pause. End or replace pauses first |
| 0079 | #1505, dead letters and operator alerts | Dead letters stay in their queue and are tried again; the queue section of the console fails; each hour an alert says that the database could not be read, if a destination is set | Safe for the schema. Remove the dead-letter consumer first: the older Worker takes those messages as new work |
| 0099 | #1549, stop notes on review links | No review link can be made; existing links open | Safe; older Worker keeps hiding stop notes |
| 0100 | #1555, work sessions | Project chats and final deletion of projects fail | **Not possible**: the same release adds Durable Object `v5` |
| 0101 | #1500, plan periods | **New projects, jobs, uploads and exports fail** | Safe; use is not counted meanwhile |
| 0102 | #1507, measured use | **Paid requests do not start** | Safe; new reservations carry no price version |
| 0103 | #1515, account deletion | **Signed-in requests, tokens and review links fail** | A waiting account gets full access again; nothing is deleted meanwhile |
| 0104 | #1517, storage | Uploads fail once a storage limit is set | None: the table is no longer used |
| 0105 | #1521, account protection | **Password sign-in, the token list and assistant proposals fail** | Token spending limits and the waits after wrong passwords stop working |
| 0106 | #1502, connections to outside tools | Connections and Speckle imports fail; the rest works | Safe; connections and receipts are kept but not shown |
| 0107 | #1502, changes returned by a linked program | Returned changes are refused and the Live link panel fails | Safe; changes already returned are kept but not shown |
| 0108 | #1482, review replies and notices | The owner's review and take list and the notices fail; review links and jobs still work | Safe; the owner's comments on takes are kept but not shown |
| 0109 | #1488, checks of a package by a registered program | No check of a package can be asked for or read; packages still download | Safe; checks already made are kept but not shown |
| 0110 | #1488, how long a package is kept | Making and listing packages fails | Safe; the older Worker never removes a package whose time is over |
| 0111 | #1488, links to a package | Package links and receipts fail | Safe; links already sent open nothing until the newer Worker is back |
| 0112 | #1491, permissions of a connection | **Every token and connected app is refused, and none can be made** | Safe; a connection's extra permissions are not used, and its application is not shown |
| 0113 | #1489, private project evidence | Knowledge fails; the rest works | Safe; sources and findings are kept but not shown |

0038 to 0040, 0042 and 0043 were handed out before 0041 merged. 0049 to 0071
were handed out before 0072 merged, 0077 and 0078 before 0079, and 0081 to 0084 before
0085. 0086 to 0098 were reserved and given back when 0099 was given out. None of them was
used, and they stay empty. `npm run migrations:plan` prints the next free number.

**Before 0073.** It stops, and changes nothing, when an account was charged more than its
wallet holds. Only a wallet lowered by hand can be like that. This lists them; it should
return no rows:

```sql
SELECT r.user_id, SUM(r.settled_microcredits) AS charged, COALESCE(w.funded_microcredits, 0) AS funded
FROM workspace_credit_reservations r LEFT JOIN workspace_credit_wallets w ON w.user_id = r.user_id
GROUP BY r.user_id HAVING charged > funded;
```

## Applying and undoing

- **Order:** apply the migrations, then deploy the Worker. `/api/health` answers
  `schema: "behind"` when the database lacks one the Worker was built with, and the
  release smoke then fails with `SMOKE_SCHEMA`.
- **Interrupted:** each file is applied whole or not at all. Run the same command again;
  it continues with the first file that is missing.
- **Undoing:** there are no down migrations. Every planned one only adds, so the earlier
  Worker runs on the new schema, with the exception above. To undo the schema itself,
  write a new migration.
- **Restoring:** the migration command records a D1 Time Travel bookmark first ([deployment.md](deployment.md#database-backup-and-restoration)).
  Going back to it also undoes everything people did since, including deletions and
  payments. Follow [project-restore-rehearsal.md](project-restore-rehearsal.md), not this page.
- **Durable Objects** have their own list in `wrangler.toml`. `v3` (`WithdrawalLog`) is
  one way: once deployed, no earlier version can be deployed again. Fix problems after it
  with a new version, never a rollback. Its release needs the owner's approval
  ([withdrawal-record.md](withdrawal-record.md)). `v4` (`UserFeed`) is one way too
  ([live-progress.md](live-progress.md)). `v5` (`WorkSession`, [sessions.md](sessions.md)) is one way too.

## What is tested

`scripts/deployment/migration-upgrade.test.ts` starts from **every** earlier version with a
row in every table, applies the rest, and compares: the same schema as a new database, no
broken reference, and every old value kept. It also stops each file part way and applies
it again. A new table that cannot be given a row automatically fails until it is listed.

This runs on SQLite, not D1. Applying through Wrangler is covered for two example files in
`migration-resume.test.ts`, and applying the last real ones, with the export, dry run and
comparison around it, in `applied.test.ts`. No production or staging database has been read or changed.
