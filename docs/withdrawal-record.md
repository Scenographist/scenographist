# Record of deletions and revoked access (#548)

A database restore brings back scenes, links and tokens that were removed since the
backup. This record says what they were. It lives in a Durable Object per account
(`WithdrawalLog`, named by user id), which a D1 restore does not touch.

**Status: built, off by default, not deployed.** The
[restore plan](project-restore-rehearsal.md) reads it in the local rehearsal; no tool
runs that plan against a real environment yet.

## What it holds

An entry has a sequence number, a kind, an id, a project id for files and scenes, and
two times. No names, text or file bytes. A file's id is the SHA-256 of its bytes.

| Kind | Recorded when |
| --- | --- |
| `project` | A project is deleted for good. Its entry covers its scenes and files. |
| `scene` | One is deleted for good on its own. |
| `file`, `chat`, `task`, `export-package` | One is deleted on its own. |
| `file-check` | The safety check of a project file is withdrawn. The file stays listed for its owner, and no longer opens. |
| `account` | A whole account is deleted for good ([how](account-deletion.md)). It covers every project of the account. |
| `review-link`, `package-link`, `estimate-link`, `api-token`, `admin-grant` | Access is revoked, including a connected app's grant ended for any reason. |

A project or scene in Recently deleted (#353) has no entry yet: it gets one when the
hourly sweep deletes it for good, after 30 days. A backup from before it was deleted
brings it back as live, and its review links and project tokens work again until it is
deleted again. Someone has to check for this before the site reopens.

The **last** entry for a target decides. The same file uploaded again to the same
project adds a `returned` entry, so a restore must not remove it. It is confirmed only once
the file is stored.

Deleting a project or scene first hides it for 30 days
([Recently deleted](recently-deleted.md)). It is recorded when the hourly job deletes it
for good, and never if it is restored.

## Rules

- **A deletion is noted first, then done, then confirmed.** If it cannot be noted, the
  user gets a 503 and nothing is deleted.
- **An entry with no `settledAt` was asked for but not confirmed.** Retrying the
  deletion or upload confirms it. Otherwise a person decides.
- **A revocation is never blocked.** It happens first and is recorded after. The hourly
  job records any that were missed in the last two days.
- **Entries are kept for 90 days** (`WITHDRAWAL_RETENTION_DAYS`) and dropped from the
  front only, when the account next records something. Do not restore an older backup.
- **No gap:** every sequence after `prunedThrough` up to `through` must be present.

It also lists the scenes edited while recording was on, by id. That tells a coordinator that
lost its data from a scene nobody edited:
[how it is used](project-restore-rehearsal.md#no-number-never-edited-or-lost).

The object named `coverage` holds `since`: recording has been on, with revocations caught
up, from then to `last`. Hold a restore to any earlier point. `since` starts again if the
hourly job fails for more than two days, and is cleared when it finds recording off.

## Turning it on

The staged procedure, with checks and what to do when a stage fails, is in
[withdrawal-record-rollout.md](withdrawal-record-rollout.md). In short:

1. Deploy with `WITHDRAWAL_RECORD = "off"`. This adds the Durable Object class, and
   Cloudflare does not allow rolling back to a version from before it.
2. In a later release set `WITHDRAWAL_RECORD = "on"` for that environment.
3. After the next hourly job (minute 17), check that `coverage` has a `since` in its `state` table.

To look inside an object, use Cloudflare's
[database export](https://developers.cloudflare.com/durable-objects/observability/export-database/)
with class `WithdrawalLog` and the user id, or `coverage`, as the name. No route serves it.
**An export can miss the latest writes, so it is for inspection only.** A restore must ask
the live object.

**Rollback:** set it to `"off"`. Deleting and revoking work as before, and what was
recorded stays. Do not remove the class: that deletes the record.

## Limits

- A backup from before a project or scene was hidden brings it back as a live one if it is
  restored within those 30 days. Its owner can delete it again.
- It does not know about anything removed before it was on.
- Turning it off and on again between two hourly jobs leaves a gap that `coverage` does
  not show. Write down such a change.
- Not recorded: discarded brief drafts, signing out, and a scene cleaned up after a
  failed breakdown. The restore plan already signs everyone out.
- It is in the same Cloudflare account as the database, so it does not survive losing
  that account.
- The remote preflight does not check for the deployed `WITHDRAWAL_LOG` binding, because
  that check would block the release that adds it.

## The witness

After each entry the Worker also tells a second object of the same account
(`witness:{user id}`, same class, no new migration) how long the record is. If the
record alone is later put back in time, it is shorter than its witness and a restore
stays closed. Telling it is best effort: if that fails, the deletion still counts, and
the witness is behind until the next entry. It can miss a rewind, but never report one
that did not happen.
