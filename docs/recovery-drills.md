# Recovery measures and drills (#131)

## Measures

`worker/services/recovery/consistency.ts` builds a read-only `RecoveryReport`.
Super admins read it at `GET /api/admin/recovery`. It comes in the overview's
section envelope (`status`, `asOf`, `sourceAsOf`, `reason`, `data`), and the
console shows it as the "Recovery check" panel on the Operations overview.

- **On demand.** It runs only when an admin presses Run check, never with the 60 s refresh, because it heads and lists R2 objects.
- **`degraded`** when a row names a missing object or an object has no owning row.
- **Partial checks.** A bound that cut a check short is stated in `reason` ("partial check: …") and marked "partial" on the figure, never reported as a full pass.
- **`unavailable`** (`source query failed`, no `data`) when D1 or R2 cannot be read.
- **Dead letters** show how many were recorded in the last 24 hours (#1325).

| Measure | Source | Notes |
| --- | --- | --- |
| Queue age by workload, failed exports | #166 `worker/services/admin/overview.ts` | Already in the overview; not duplicated here. |
| Retry continuations and failed jobs, last 24 h | `generation_jobs.retry_of`, `status` | |
| Dead letters | `dead_letters` | Recorded in the last 24 hours. One that could not be recorded yet is still in its queue: read the depth in the Cloudflare dashboard. |
| Rows whose object is missing | Newest succeeded `generation_jobs` (output keys) and `export_files` | `HEAD` per key, bounded by `rowLimit` (200). |
| Objects with no row | R2 `users/` listing, bounded by `listLimit` (5000) | Only owned prefixes are checked: `models/`, `layouts/`, `worlds/<object>/<job>/`, `exports/<package>/`, and project files `projects/<project>/files/<sha256>` (#152; the project must exist and belong to the user in the key). User uploads are never reported as orphans. |

The report holds counts and opaque row/job/package ids, never an R2 key, user
id, prompt or title. Each bounded check says when its bound cut it short.

## Drills

The drills ran **locally on disposable state with synthetic data**. Staging
drills need a staging environment with its own resources (see
`docs/deployment.md`); no isolated staging target has been verified for this
run, so those drills remain blocked. Disaster recovery is **not** certified by
these records.

| Drill | How | Local record |
| --- | --- | --- |
| Duplicate queue delivery | `worker/test/duplicate-delivery.test.ts` (one batch, redelivery after start, after success/failure, after removal), plus concurrent duplicates in `provider-enqueue.test.ts` | Provider `start` is called once in every case. |
| Interrupted upload | `worker/test/recovery-drills.test.ts`: a streamed scan upload ends at 512 of 1024 declared bytes | 400, no object stored; a full retry stores one object. This drill found that the route answered 500. It now answers 400. |
| Stale scene revision | `worker/test/scenes.test.ts` ("rejects stale edits"), `scene-recovery.test.ts` (cache loss and eviction) | 409; the accepted document survives cache loss. |
| Restore from D1 export plus R2 manifest into a separate environment | `scripts/drills/restore-local.ts` | `docs/evidence/recovery-drills/` |

### Restore drill

```bash
npm run build:client   # optional; the drill uses only the API
node --import tsx scripts/drills/restore-local.ts --record docs/evidence/recovery-drills/<date>-restore-local.json
```

1. Seeds a source Worker (fresh local state): user, project, scene, and an uploaded asset set on a scene object; plus (#473) a project upload, a frozen take with a thumbnail, the take's engine export package and its publication.
2. `wrangler d1 export` the database. Writes an R2 manifest (key, size, SHA-256) of every key in the restore inventory (below).
3. Imports the export into an **empty** second state directory and copies each manifest object, store by store.
4. Starts the restored Worker, signs in with the seeded credentials, reopens the scene and downloads the asset; downloads the upload, every export file and every published file; then edits the scene and downloads the package's files again.

**Restore inventory (#473).** `restoreInventory` lists every object the application needs, with its owner and store:

| Store | Found from | Owner in the record |
| --- | --- | --- |
| `scene-assets` | keys in `scenes.graph` | `scene <h> object <h>` |
| `generation-outputs` | `generation_jobs.output_keys` | `job <h>` |
| `export-files` | `export_files.r2_key` of written (`succeeded`) files; the package's `limitations.json` beside them (#559), from the bucket listing, because no row names it and older packages have none | `export <h> file <h>`, `export <h> limitations` |
| `archived-takes` | `take_publications.r2_prefix`: `publication.json` and each file in the stored manifest; `takes.thumbnail_r2_key` | `take <h> publication…`, `take <h> thumbnail` |
| `project-uploads` | the bucket listing, `users/<u>/projects/<p>/files/<sha256>`, kept when project `<p>` exists and belongs to `<u>` (uploads have no row) | `project <h> upload <h>` |

A key needed by several owners or stores is one manifest entry with every owner. An object under `exports/`, `publications/` or `projects/<p>/files/` that no row or project owns is an orphan: counted per store in `unreferencedObjects.byStore`, never restored. An upload's key is the SHA-256 of its bytes, so that digest is what must come back: a source object with other bytes is reported as `bytes differ`. Because uploads have no row, an upload already deleted from the source cannot be seen. Brief drafts (`projects/<p>/brief-draft.json`) are not in the inventory. A publication whose stored manifest cannot be read stops the inventory (the drill ends `failed`): its files are not left out silently.

**Per-store report.** The record's `stores` has one line for D1 and one per store: `objects`, `restored`, `affected`, `recoverySeconds` (seconds from the first write to a target until that store's last object was read back; an interruption is included) and `lastConsistentRevision` with its `revisionBasis`. That is the highest scene revision of a unit whose every object came back identical: the scene's revision for `scene-assets`, the revision frozen in the package snapshot for `export-files`, the revision the take was frozen at for `archived-takes`. Jobs and uploads carry no scene revision, so theirs is `null` and the basis says why. `recoverySeconds` at the top is the time until the known scene reopened. These are seconds on a local emulation, not a recovery-time objective. `oldPackageUnchangedAfterEdit` is true when, after one more scene edit in the restored environment, every export file and published file still has the SHA-256 the source served.

It passes when revision, title, object asset and asset bytes match **and every
referenced object in the manifest comes back byte-identical**. The record's
`status` tells the outcomes apart, and the exit status follows it (records also carry it as `exit`):

| `status` | Meaning | Exit |
| --- | --- | --- |
| `complete` | The known scene reopened, and every manifest object was restored with the same SHA-256. | 0 |
| `incomplete` | The restore ran, but `affected` names each scene object (or job) whose object is `missing in source`, `not restored` or has `bytes differ`. The known scene may still reopen (`knownSceneReopened`). | 1 |
| `failed` | The drill could not finish, or an object could not be read for a reason other than "the specified key does not exist"; the last step says why. A failed read is never reported as a lost object. | 1 |
| (usage) | An unsupported or remote flag was given; nothing was created. | 2 |

The manifest maps each R2 key to the scene object or generation job that
references it. A key the source no longer holds is recorded as missing in the
source and the drill goes on, instead of stopping at the export step. Ids are
written as `sha256:<first 12 hex of SHA-256(id)>`, so an operator with access to
the database can match an affected scene or object to its row and reopen it.
Objects under `users/` that nothing references (orphans, see the Measures
table) are counted in `unreferencedObjects` and are not restored.

**Preflight.** Before any restore command writes, `scripts/drills/restore-preflight.ts`
checks the source and target and refuses (exit 3, `status: "refused"`) unless:

| Check | Refusal code |
| --- | --- |
| The target is not production and is a different environment | `target_is_production`, `same_environment` |
| No binding is missing, shared with the source or reused in the target: Worker, D1 database, R2 bucket, Queue, DLQ | `shared_binding` |
| The backup manifest is `scenographist.restore-backup/v1`, names this source and was taken with this export (SHA-256) | `unknown_manifest`, `manifest_source_mismatch`, `export_mismatch` |
| The backup finished: `complete: true` and every counted object present | `backup_incomplete` |
| The target is empty (no user tables, no objects) | `target_not_empty` |
| No earlier run into this target is recorded in its `restore-journal.json` | `interrupted_run` (started, never finished: use a new empty target), `repeated_run` (finished: verify instead) |
| The target's state is known: a readable journal with a known phase, and counted tables and objects | `unknown_target_state` (never read as empty) |

Objects already missing in the source are a warning (`objects_missing_in_source`);
the restore goes on and reports them. The local drill fills the endpoints with
disposable local ids, one per binding; a staging operator fills the same shapes
from the owner-approved resource map. Every drill ends by running the preflight
again on its own restored target, which must be refused (`Repeat refused`).
`--interrupt-after-d1` stops after the D1 import, as a lost session would,
shows the rerun on that target refused as `interrupted_run`, and then does what
the refusal says: the preflight passes on a new empty target, which is restored,
verified and reopened. The abandoned target is left for the owner to discard.

`--skip-r2` is the negative control: restoring D1 alone must end `incomplete`,
name the known scene's object as `not restored`, and fail the asset check (404).

`--lose <export-files|archived-takes|project-uploads>` leaves one object of that store out of the R2 copy. The run must end `incomplete` (exit 1) and name only that object, in that store, as `not restored`.

`--with-faults` and `--interrupt-after-d1` each run on their own (and still together). Since #473 `--with-faults` also puts one orphan in each of the three stores, deletes one export file and one published file from the source, and overwrites one upload with other bytes; the run must name exactly four affected owners (the scene object with the lost blob, the export file and the published file as `missing in source`, the upload as `bytes differ`), which the `Fault classification` step checks.

`--fail-migration` tests a failed migration on two disposable targets. It applies the real migrations plus one synthetic migration (`9999_drill_failing_migration.sql`: a valid `CREATE TABLE`, then an insert into a table that does not exist). On an empty target the real migrations apply and the last one fails; what is left is not empty, so the restore preflight must refuse it (`target_not_empty`). On the restored target the command must fail, `d1_migrations` must not list the migration, its table must not exist, and the table count, applied migrations, scenes and revisions must be what they were; the reopen checks then run against that target. The run ends `complete` (exit 0) only when all of that holds; the record's `failedMigration` has both attempts. This shows what local D1 does with a failed migration file, not what a remote database does.

`scripts/drills/restore-local.cases.ts` runs the real drill once per case (clean, `--lose` for each store, `--with-faults`, `--interrupt-after-d1`, `--fail-migration`, `--skip-r2`) and checks the exit status, the failed steps and the per-store report: `node --import tsx --test scripts/drills/restore-local.cases.ts` (about four and a half minutes here, three drills at a time). The `deployment-preflight` CI job runs it after the unit tests and the clean drill, so a `--lose` run that exits 0 fails CI.

`--with-faults` is a local rehearsal of a damaged source. Before the export it
adds a second object whose asset blob is then deleted, a healthy asset shared by
two more objects, an orphan object under `models/` with no job row, and a scan
upload that declares 1024 bytes, sends 512 and drops the connection. The
manifest must hold three scene asset keys for the four referencing objects, the shared key
once with both owners. The run must end `incomplete`; of the scene's own
assets it names only the object with the lost blob; both objects of the shared asset must reopen with its bytes;
the interrupted upload must leave no stored object.

`--keep-backup <dir>` keeps the disposable export, manifest, endpoint intents, target states and journal, so the [staging handoff](staging-restore-handoff.md#7-local-dry-run-of-this-handoff-10-december-2026) commands can be run against a real known-scene backup. Its contents are synthetic but include raw keys: keep it in scratch space.

The executable is **local-only**. It rejects `--remote`, `--env`, unknown or
incomplete flags before creating state. `--help` performs no drill. Both Workers
use OS-assigned ports and must announce readiness from their own subprocess;
an existing localhost response cannot be mistaken for the disposable Worker.
The record's environment remains local even if remote credentials are present
in the caller's shell; `prepareLocal` removes those credentials and bindings.

Staging is a separate owner operation, not a `--remote` mode of this script. The
step-by-step operator script is [staging-restore-handoff.md](staging-restore-handoff.md);
`scripts/drills/restore-preflight-cli.ts` runs this preflight offline on the
reviewed deployment intent files.
Before any drill, verify the deployed source/restore Worker binding identities,
separate D1 databases, private R2 buckets, queues/DLQs and DO namespaces against
an owner-approved resource map. A preview name alone does not prove isolation.
Use only disposable synthetic fixtures, with providers mocked or disabled.
Record interruption cleanup/retry, stale-revision refusal and duplicate delivery
without a second provider task. Export the fixture D1 and an R2 manifest with
sizes and SHA-256; restore into an independently empty destination, then sign
in, reopen the known scene and verify every fixture asset's bytes. Never point
these drills or a restore at production, and never publish SQL dumps, credentials
or raw object keys. Retain dated, sanitized commands and observations.

## Independent local validation — 9 December 2026

S03 reused #187 at `2d8999b` in an isolated branch from main `dcd087e`.
The drill safety follow-up is recorded against full commit
`2fc83cf5dd12dc7a2c1bdff5a4d5b417e293e8a8`:

- [Dated fixture results and exact command](evidence/recovery-drills/2026-12-09-s03-local-drills.json):
  39 Worker tests passed, covering interrupted scan upload, stale revision,
  duplicate delivery/concurrent claims and bounded read-only consistency.
- [Positive restore](evidence/recovery-drills/2026-12-09-s03-restore-local.json):
  exit 0; a fresh source D1 export and R2 manifest restored into a separate empty
  local state; authenticated reopen matched revision 3, title, object asset
  reference and the known 70-byte asset's SHA-256 (HTTP 200).
- [D1-only negative control](evidence/recovery-drills/2026-12-09-s03-restore-local-negative-control.json):
  `--skip-r2` deliberately exits 1. Scene metadata still matches but the asset
  returns HTTP 404, so this is an observed failure, not a successful restore.

Commands (each uses only fresh temporary local state):

```sh
node --import tsx --test scripts/drills/*.test.ts
node --import tsx scripts/drills/restore-local.ts --record <local-record.json>
node --import tsx scripts/drills/restore-local.ts --skip-r2 --record <negative-control.json>
```

The six drill-tool checks cover rejecting remote/target flags before state or
record creation, help without side effects, independently assigned loopback
ports, early exit, failure to spawn and timeout cleanup. CI runs those checks
and an actual disposable positive restore; the deployment typecheck includes
the drill sources. The full local regression run passed 835 Worker / 434 client
tests, four TypeScript targets, 70 deployment and 3 security / 4 privacy checks,
plus production client build. Provider calls were mocked; live Workers AI is
disabled in tests. No staging or live-provider acceptance is inferred.

### Exact outstanding dependencies

The connected account inventory exposed recognizable **production** resources,
but no verified isolated staging source or empty restore destination. No
production application data or secrets were accessed and no production write was attempted.
All four remote drills remain blocked: interrupted upload, stale revision,
duplicate delivery and restoring/reopening the known scene plus assets.
The owner must supply the authorized source/restore resource map and access;
the local script cannot perform those remote drills. Do not certify recovery
from these local records.

#128 is also still unmerged. After its prerequisites and the existing overview
lineage land, wire this report into that protected contract rather than adding
a competing endpoint. Queue age by generation/export workload and export
failures already exist in proposed #166. The continuation count in this report
means new jobs with `retry_of`, **not Queue delivery attempts**. DLQ depth and
delivery retry counts need an actual measurement source; unavailable must stay
distinct from zero. Missing/orphan counts cover the stated bounded prefixes,
not every scene/reference asset in the account. This follow-up changes no
metrics runtime, grant, migration or admin API before the requested prerequisite.

Primary references checked 9 December 2026:
[D1 import/export](https://developers.cloudflare.com/d1/best-practices/import-export-data/),
[Queues at-least-once delivery](https://developers.cloudflare.com/queues/reference/delivery-guarantees/),
[Wrangler R2 local object commands](https://developers.cloudflare.com/workers/wrangler/commands/r2/).
CLI flags were also checked against installed Wrangler 4.171.1.

## Restore rehearsal with a damaged source (S01, 9–10 December 2026)

**This is a local rehearsal, not the required staging restore.** It shows what an
operator will see; the separate staging restore under "Exact outstanding
dependencies" and the [staging handoff](staging-restore-handoff.md) are still owed.

Records, all at commit `f6d763c49c2642db52e544dad0f4c4788ae9820f`, disposable local state and synthetic data:

| Run | Command | Status, exit | What the operator sees |
| --- | --- | --- | --- |
| [Combined](evidence/recovery-drills/2026-12-10-s01-rehearsal-combined.json) | `restore-local.ts --with-faults --interrupt-after-d1 --record …` | `incomplete`, 1 | Manifest: 3 keys for 4 objects, the shared asset once with 2 owners. Preflight passes with `objects_missing_in_source`; interrupted after D1; rerun refused (`interrupted_run`, `target_not_empty`); a new empty target passes and is restored; only the lost-asset object is `affected` (`missing in source`); the known scene and both shared-asset objects reopen with matching bytes; repeat refused. |
| [Clean source](evidence/recovery-drills/2026-12-10-s01-rehearsal-complete.json) | `restore-local.ts --record …` | `complete`, 0 | Every referenced object restored with matching SHA-256; known scene reopened; repeat refused. |
| [Damaged source](evidence/recovery-drills/2026-12-10-s01-rehearsal-withfaults.json) | `restore-local.ts --with-faults --record …` | `incomplete`, 1 | As the combined run, without the interruption. |
| [Interrupted run](evidence/recovery-drills/2026-12-10-s01-rehearsal-interruptafterd1.json) | `restore-local.ts --interrupt-after-d1 --record …` | `complete`, 0 | Rerun on the interrupted target refused; resumed into a new target, which completes. |
| [Negative control](evidence/recovery-drills/2026-12-10-s01-rehearsal-skipr2.json) | `restore-local.ts --skip-r2 --record …` | `incomplete`, 1 | The known scene's object is `not restored`; the asset check fails (404). |

Gaps found by these rehearsals, fixed in the verifier:

- Before 9 December the damaged-source run stopped at the manifest step with
  `Drill aborted: wrangler r2 object failed` and named no scene or object, and a
  restore missing any object other than the known asset still reported PASSED.
- On 10 December the combined run reported the healthy shared asset as `not
  restored` on both its objects, while the same restored Worker served it with
  matching bytes. The read had failed with `EISDIR`: a scratch file name collided
  with an environment folder, and any failed read was counted as a lost object.
  Reads now tell R2's "the specified key does not exist" apart from every other
  failure (which ends the drill `failed`), and scratch files have their own folders.

Superseded 9 December records, kept as they were merged with #283 (before the
shared asset and the resume into a new target):
[clean](evidence/recovery-drills/2026-12-09-s01-rehearsal-complete.json),
[damaged](evidence/recovery-drills/2026-12-09-s01-rehearsal-withfaults.json),
[negative control](evidence/recovery-drills/2026-12-09-s01-rehearsal-skipr2.json),
[interrupted, refused with exit 3](evidence/recovery-drills/2026-12-09-s01-rehearsal-interruptafterd1.json).

## Restore drill across export files, takes and uploads (B92, #473, 13 December 2026)

Local records at commit `d22dd9f`, disposable local state and synthetic data, three runs side by side on one machine. **Not a staging restore**; the seconds are those of a local emulation.

| Run | Command | Status, exit | Per store: objects, last consistent revision, verified after |
| --- | --- | --- | --- |
| [Clean source](evidence/recovery-drills/2026-12-13-b92-restore-complete.json) | `restore-local.ts --record …` | `complete`, 0 | See the record's `stores`: 1 scene asset, 4 export files, 2 take objects, 1 upload, all restored; old package unchanged after a scene edit. |
| [Damaged source, on its own](evidence/recovery-drills/2026-12-13-b92-restore-withfaults.json) | `restore-local.ts --with-faults --record …` | `incomplete`, 1 | Four affected owners, one per store: scene object, export file and published file `missing in source`, upload `bytes differ`. Four orphans counted, none restored. |
| [Interrupted run, on its own](evidence/recovery-drills/2026-12-13-b92-restore-interruptafterd1.json) | `restore-local.ts --interrupt-after-d1 --record …` | `complete`, 0 | Rerun refused (`interrupted_run`), resumed into a new target; every store restored. `recoverySeconds` includes the interruption. |
| [Failed migration](evidence/recovery-drills/2026-12-13-b92-restore-failmigration.json), at commit `8e17067` | `restore-local.ts --fail-migration --record …` | `complete`, 0 | The synthetic migration failed on both targets (wrangler exit 1), was not recorded and left no table. The half-prepared empty target was refused (`target_not_empty`); the restored target kept 39 tables, 24 applied migrations and the scene revision, then reopened. From this commit the take also has a thumbnail, so `archived-takes` holds 3 objects. |

The `--lose` and `--skip-r2` cases were run through `scripts/drills/restore-local.cases.ts` (7 cases passed locally) and are not kept as records.

## Restore drill repeated with the withdrawal record in the build (#548, 25 December 2026)

Local records at commit `0acab40b`, disposable local state and synthetic data, run one after another. **Not a staging restore**; the seconds are those of a local emulation. Withdrawal recording was off, as it is by default.

| Run | Status, exit | Restored and verified in | Result |
| --- | --- | --- | --- |
| [Clean source](evidence/recovery-drills/2026-12-25-s02-restore-complete.json) | `complete`, 0 | 33.9 s, of which D1 1.8 s | Every store restored; the known scene reopened at its revision with matching bytes; a second run was refused. |
| [Damaged source](evidence/recovery-drills/2026-12-25-s02-restore-withfaults.json) | `incomplete`, 1, as intended | 42.3 s | The four planted faults were each reported, one per store. |
| [Interrupted after the database](evidence/recovery-drills/2026-12-25-s02-restore-interruptafterd1.json) | `complete`, 0 | 46.5 s, including the interruption | The half-restored target was refused and a new one completed. |

This drill does not read the withdrawal record. The rules about deleted content, revoked access and revision numbers are in [the project rehearsal](project-restore-rehearsal.md).
