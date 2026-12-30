# Staging restore handoff (#131)

The short owner checklist for #131, #132 and #146 is [owner-acceptance-131-132-146.md](owner-acceptance-131-132-146.md).

This is the operator script for running the four #131 drills in staging. It
translates the local rehearsal in [recovery-drills.md](recovery-drills.md)
(records `evidence/recovery-drills/2026-12-10-s01-rehearsal-*.json`) into
remote steps. **Nothing here has been run against a remote resource.**

The owner is responsible for the following gates. This page approves or creates
none of them:

- approve or provision the staging source and the empty restore destination;
- grant the read and write tokens and the scoped R2 credentials;
- run every step marked **writes**;
- decide whether recovery can be called certified.

Two different things are described here:

- **Local dry run (section 7).** This was done on 10 December 2026 with
  disposable local state. It checks these commands and refusals mechanically.
- **Staging restore (sections 0–6).** This has not been done, and it is owed by
  the owner.

A dry run never stands in for the staging record.

## Operator checklist (one staging session)

The smallest evidence set still missing is five records: the resource map plus
one record per #131 drill (§6). They can all come from one seeded source, in
this order. Stop at the first box that does not read as expected.

| # | Step | Gate | Expect, or stop |
| --- | --- | --- | --- |
| [ ] 1 | §0: source and empty destination approved; both intents written; providers disabled or mocked | Owner | All four §0 "Owner" rows done |
| [ ] 2 | §1: both `npm run preflight … --online --json` | Read-only | No `CF_*`, `RESOURCE_MISSING` or `LIVE_BINDING`; five restore values differ from the source's. Save `<date>-staging-resource-map.json` |
| [ ] 3 | §2 seed: account, project, scene, three assets on four objects | **Writes** (source) | Scene id, revision, title and asset SHA-256s noted in the backup directory |
| [ ] 4 | Stale revision: `POST /api/scenes/:id/ops` with an old `baseRevision` | **Writes** (source) | 409; reopen unchanged. Save `<date>-staging-stale-revision.json` |
| [ ] 5 | Interrupted upload: declare 1024 bytes, send 512, drop; then a full retry | **Writes** (source) | No object, then exactly one. Save `<date>-staging-interrupted-upload.json` |
| [ ] 6 | Duplicate delivery with the provider mocked | **Writes** (source) | One provider start. Save `<date>-staging-duplicate-delivery.json` |
| [ ] 7 | §2 backup: export, object reads, `manifest.json` with `complete: true` last | Read-only | Shared key listed once |
| [ ] 8 | §3: observe the destination, then `restore-preflight-cli.ts` | Read-only | Exit 0. Exit 3: act on the code; exit 2: fix the named input |
| [ ] 9 | §4: journal `started`, D1 import, R2 puts, deploy, verify, reopen, journal `finished` | **Writes** (destination); deploy is the owner's | `complete`. Save `<date>-staging-restore.json` |
| [ ] 10 | §3 preflight again | Read-only | Exit 3, `repeated_run` and `target_not_empty` |

If the session stops between 9's journal `started` and `finished`, go to §5
and note the last step that printed `ok`. The owner reviews the records
before recovery is called certified.

## 0. Prerequisites

| Prerequisite | State on 10 December 2026 | Where |
| --- | --- | --- |
| Read-only recovery report (missing rows, orphans, partial bounds) | On main | `GET /api/admin/recovery`, "Recovery check" panel |
| Operations overview (#128): queue age, failed exports | #128 closed 9 December 2026 | `GET /api/admin/overview` |
| Dead letters | Recorded in the last 24 hours | Recovery check; the depth of the queue itself is in the Cloudflare dashboard |
| Staging source with its own resources | **Not verified.** Only production resources were seen in the connected inventory. | Owner |
| Empty restore destination, separate from source and production | **Not provisioned** | Owner |
| Deployment intent for each side, in the `deployment/intent.example.json` shape | Owner writes `deployment/staging-source.local.json` and `deployment/staging-restore.local.json` (both Git-ignored `*.local.json`) | Owner |
| Migrations applied to the restore destination | **No.** The destination must stay empty: the D1 import creates the schema. | — |
| Providers | Absent or mocked. Never a paid call. | `docs/deployment.md` |
| Fixture data | Synthetic only: one throwaway account, one project, one scene and at least three assets, one of them shared by two objects | This page, step 2 |

`scripts/deployment/cli.ts` accepts only the targets `local`, `preview` and
`production`. Both staging sides are therefore checked as `--target preview`,
each with its own `--config` and `--intent`. The restore preflight then tells
the two sides apart by the environment labels `staging-source` and
`staging-restore`, which must differ and must not begin with `prod`.

## 1. Map each role to an approved resource (read-only)

Run both commands. They only send `GET` requests to the Cloudflare API with a
read-scoped token, and they write nothing:

```bash
npm run preflight -- --target preview --config <owner source config> --intent deployment/staging-source.local.json --online --json
```

```bash
npm run preflight -- --target preview --config <owner restore config> --intent deployment/staging-restore.local.json --online --json
```

| Role | Intent field | Observation that maps it | Must read |
| --- | --- | --- | --- |
| Source Worker | `workerName` | Worker settings were read; no `CF_READ`/`CF_PERMISSION` on `worker` | A deployed Worker with the reviewed bindings |
| Source D1 | `databaseId` | No `DB` / `CF_SHAPE DB` finding (D1 uuid equals the intent) and no `LIVE_BINDING DB` | That uuid, bound as `DB` |
| Source R2 (private) | `bucketName` | No `BUCKET` / `LIVE_BINDING BUCKET` finding | That bucket, bound as `BUCKET` |
| Source Queue and DLQ | `queueName`, `deadLetterQueue` | No `RESOURCE_MISSING queues`, no `CF_PAGINATION queues`, no `LIVE_CONSUMER` | The Worker consumes the queue, with that DLQ |
| Source Durable Objects | — | No `LIVE_BINDING SCENE_GRAPH` / `GENERATION_JOB` | `SceneGraph` and `GenerationJob` bound to this Worker |
| Restore Worker, D1, R2, Queue, DLQ | the same fields in the restore intent | The same rows, read from the second command | Five values that are all different from the source's |
| Not production | `ENVIRONMENT` var, origin | `LIVE_ENV` / `LIVE_ORIGIN` findings read as expected, with the origin as the owner approved it | Neither origin is the production origin |

If the restore Worker is not yet deployed, its intent sets `newWorker: true`
and the first command reports `WORKER_INITIAL`. That is acceptable for the
mapping. The restored Worker is deployed in step 4, after the import.

Record the two JSON reports, minus the account id, as
`<date>-staging-resource-map.json`. A matching name alone does not prove
isolation. The uuids and bindings that were read do.

## 2. Seed the source and take the backup

The source is seeded with synthetic data. **Writes (source only).**

1. Seed through the API, as the local drill does: register a throwaway account,
   `POST /api/projects`, then `POST /api/projects/:id/scenes`. Upload three PNG
   assets with `POST /api/assets` and set them on four scene objects with
   `POST /api/scenes/:id/ops`. One asset is set on two objects.
2. Write down the scene id, its revision and title, and each asset's SHA-256.
   These values stay in the protected backup directory, never in Git.

Then take the backup. **Read-only against the source.**

```bash
npx wrangler d1 export DB --remote --config <owner source config> --output <backup>/d1.sql
```

```bash
npx wrangler d1 execute DB --remote --config <owner source config> --json --command "SELECT id, graph FROM scenes"
```

```bash
npx wrangler d1 execute DB --remote --config <owner source config> --json --command "SELECT id, output_keys FROM generation_jobs"
```

Collect every `users/...` string from those rows. Each distinct key appears
once, even when two objects share it. For each key, run `aws s3api head-object`
and `get-object` into `<backup>/objects/`, using a profile scoped to read the
source bucket, and compute the SHA-256. Then write `<backup>/manifest.json`:

```json
{
  "contract": "scenographist.restore-backup/v1",
  "source": { "environment": "staging-source", "databaseId": "<source D1 uuid>", "bucketName": "<source bucket>" },
  "exportSha256": "<sha256 of d1.sql>",
  "createdAt": "<ISO time>",
  "objectCount": 3,
  "objects": [{ "key": "users/...", "bytes": 70, "sha256": "..." }],
  "complete": true
}
```

- If a key the source no longer holds returns 404, record it with
  `"bytes": null, "sha256": null`.
- Any other read error stops the backup.
- Write `complete: true` last, so an interrupted backup is refused.

## 3. Check before anything writes to the destination

Observe the destination's state, read-only:

```bash
npx wrangler d1 execute DB --remote --config <owner restore config> --json --command "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
```

```bash
aws s3api list-objects-v2 --bucket <restore bucket> --max-items 1 --endpoint-url <R2 endpoint> --profile <restore read profile>
```

Write the two counts to `<backup>/target-state.json` as
`{ "d1Tables": n, "r2Objects": n }`. The preflight cannot tell how old these
counts are. Observe in the same session, immediately before the preflight; if
anyone may have written to the destination since, or the session was
interrupted, observe again and overwrite the file. Then run the restore preflight on the same
intent files that were verified in step 1. It reads local files only:

```bash
node --import tsx scripts/drills/restore-preflight-cli.ts --source-intent deployment/staging-source.local.json --source-environment staging-source --target-intent deployment/staging-restore.local.json --target-environment staging-restore --manifest <backup>/manifest.json --export <backup>/d1.sql --target-state <backup>/target-state.json --journal <backup>/restore-journal.<restore D1 uuid>.json
```

The exit status decides what happens next. On exit 0 or 3 the findings are printed to standard output as JSON (`{ "ok": …, "findings": [ … ] }`) and nothing is written to standard error. On exit 2 nothing is printed to standard output, so a usage error can never be read as a passing result.

| Exit | Meaning |
| --- | --- |
| 0 | The restore may start. |
| 3 | Refused. Do not write. Act on the code below. |
| 2 | Usage error, printed to standard error: a missing flag, a placeholder intent value, an intent, manifest or export file that is missing or is not JSON, or a manifest that is JSON but not a backup manifest. The message names the flag and the file, for example `--source-intent: deployment/staging-source.local.json is not JSON.` Nothing was checked; fix that input and run again. A target state or journal that cannot be read is not a usage error: it is refused as `unknown_target_state`. |

| Code | Operator action |
| --- | --- |
| `target_is_production`, `same_environment`, `shared_binding` | Stop. Fix the resource map (step 1). Never work around this. |
| `unknown_manifest`, `manifest_source_mismatch`, `export_mismatch` | Retake the backup (step 2) from the source that was named. |
| `backup_incomplete` | The backup stopped part-way. Retake it. |
| `target_not_empty` | Use a new empty destination. Never merge into existing rows. |
| `interrupted_run` | See step 5. |
| `repeated_run` | Already restored. Go to step 4's verification instead. |
| `unknown_target_state` | The journal is unreadable or has an unknown phase, or a count is missing. Observe again read-only; if still unknown, use a new empty destination. An unobserved target is never treated as empty. |
| `objects_missing_in_source` (warning) | Go on. The run must end `incomplete` and name those objects. |

Missing is not the same as mismatched:

- **Missing in the source.** An object the source no longer held when the backup was taken is recorded with `sha256: null`. It is a warning here and is reported `missing in source` after the restore.
- **Mismatched.** A manifest taken from another source, or with another export, is an error (`manifest_source_mismatch`, `export_mismatch`). An object whose restored bytes differ is reported `bytes differ`.
- **Not observed.** An observation of the destination that the operator did not make, or cannot read, is `unknown_target_state`. A missing intent, manifest or export file is exit 2; a missing target-state file is `unknown_target_state` (exit 3).

## 4. Restore, verify, reopen

Before the first write, write the journal file
`<backup>/restore-journal.<restore D1 uuid>.json` with
`{ "runId": "<new id>", "phase": "started", "startedAt": "<ISO>", "exportSha256": "<sha>" }`.

Then restore. **Writes (destination only.)**

```bash
npx wrangler d1 execute DB --remote --config <owner restore config> --file <backup>/d1.sql
```

For each manifest object with a SHA-256, `aws s3api put-object` it into the
restore bucket under the same key, with its content type, using the restore
write profile.

Next, deploy the restore Worker. This is the owner's step: follow
`docs/deployment.md` (**Order: migrate, then deploy**). The import already
created the schema, so `wrangler d1 migrations list` must show nothing pending.

Then verify, read-only:

1. Run `get-object` on every manifest key from the restore bucket and compare
   SHA-256s.
2. Sign in to the restored origin as the throwaway account.
3. Run `GET /api/scenes/<id>` and compare revision, title and the asset on each
   object.
4. Run `GET /api/assets/<key>` for each asset, the shared one included, and
   compare SHA-256s.

Classify the result exactly as the local drill does:

| Result | Meaning |
| --- | --- |
| `complete` | Every object came back byte-identical and the scene reopened. |
| `incomplete` | Name each affected object as `missing in source`, `not restored` or `bytes differ`. |
| `failed` | A read failed for any reason other than "the specified key does not exist". A failed read is never counted as a lost object. |

### Reconcile before anyone signs in

A restored copy also brings back deleted files, revoked access and old revision numbers.
[project-restore-rehearsal.md](project-restore-rehearsal.md) says what must be undone, and the runner
that does it has only been run locally. On staging, today, an operator can read and raise the live
records through the [maintenance Worker](restore-maintenance.md), after the owner has approved it:

```bash
curl --fail-with-body -sS -X POST "https://<maintenance host>/restore-records" -H "Authorization: Bearer $MAINTENANCE_TOKEN" -H "Content-Type: application/json" --data '{"userId":"<throwaway user id>","sceneIds":["<scene id>"]}' -o <backup>/records.json
```

**Writes (highest revisions only).** Use a number one above `issuedRevisions` in that answer:

```bash
curl --fail-with-body -sS -X POST "https://<maintenance host>/raise-revisions" -H "Authorization: Bearer $MAINTENANCE_TOKEN" -H "Content-Type: application/json" --data '{"sceneRevisions":{"<scene id>":<number>}}'
```

Then run the first command again and check that `issuedRevisions` shows that number.

**Stop here.** `scripts/drills/restore-run.ts` refuses every target but `local`. Its staging connection
(D1, R2 and these two routes) is not written, because it needs an approved target to be tried on. Until
it is, the restored origin may be opened only to the throwaway account, and #548 stays open.

Finally, set the journal's `phase` to `finished` with `finishedAt`. Run the
step 3 preflight again: it must refuse with `repeated_run` and
`target_not_empty`.

## 5. Interruption and resume

If the session dies after the journal says `started`, the rerun preflight
refuses with `interrupted_run` (and with `target_not_empty` if anything
landed).

1. Do not resume into a half-written destination.
2. The owner provisions a new empty destination and writes its intent.
3. Repeat step 1 for that destination, then steps 3 and 4 with its own journal
   file. The backup from step 2 can be reused while `exportSha256` still
   matches.
4. Leave the abandoned destination for the owner to discard.

The journal only says `started` or `finished`; it does not record which step
was reached. The operator's record names the last step that printed `ok` (for
example `last acknowledged step: Restore D1`). That is for the record only:
whatever the step, the destination is not resumed.

The local `--interrupt-after-d1` record shows exactly this sequence, including
an `Interrupted` line naming the last acknowledged step.

## 6. Evidence per required drill

Each record is dated, holds the commands run and what was observed, and keeps
ids as `sha256:<12 hex>`. Records never contain SQL dumps, credentials, raw
object keys, emails or the account id.

| Drill (#131) | Staging record | Must show | Local counterpart |
| --- | --- | --- | --- |
| Interrupted upload | `<date>-staging-interrupted-upload.json` | `PUT /api/worlds/scans/upload` declaring 1024 bytes, sending 512 and dropping the connection stores no object; a full retry stores exactly one | `recovery-drills.test.ts`; `2026-12-10-s01-rehearsal-withfaults.json` |
| Stale scene revision | `<date>-staging-stale-revision.json` | `POST /api/scenes/:id/ops` with an old `baseRevision` answers 409; the accepted document is unchanged on reopen | `scenes.test.ts` ("rejects stale edits"), `scene-recovery.test.ts` |
| Duplicate queue delivery | `<date>-staging-duplicate-delivery.json` | With the provider mocked or disabled, one job redelivered gives one provider start (one task id), not two | `duplicate-delivery.test.ts`, `provider-enqueue.test.ts` |
| Restore and reopen | `<date>-staging-restore.json`, plus the resource map | Steps 1–4: preflight result, manifest identity (shared key once, with two owners), status, reopen with every asset's SHA-256, repeat refused | `2026-12-10-s01-rehearsal-combined.json`, `-complete.json`, `-skipr2.json` |
| Resume after interruption | `<date>-staging-resume.json` (if exercised) | `interrupted_run` on the first destination, a pass on the new one, then a `complete` restore | `2026-12-10-s01-rehearsal-interruptafterd1.json` (one interruption; a second interruption of the resumed restore is not rehearsed) |

Recovery stays uncertified until the owner has reviewed the restore record.
D1 plus R2 does not restore Durable Object storage or provider-side tasks (see
`docs/deployment.md`, "R2 assets and coordinated recovery").

## 7. Local dry run of this handoff (10 December 2026)

This is not a staging restore. The drill writes its real known-scene backup:
- a local D1 export and manifest, with 3 keys and the shared asset listed once;
- disposable endpoint intents, one per role;
- the destination's state before and after the restore;
- its journal.

Step 3's command is then run **verbatim**, with only those local paths and
labels substituted:

| Step 3 flag | Kept file (`--keep-backup <dir>`) |
| --- | --- |
| `--source-intent`, `--target-intent` | `source-intent.json`, `target-intent.json` |
| `--source-environment`, `--target-environment` | the two labels in `labels.json` |
| `--manifest`, `--export` | `manifest.json`, `d1.sql` |
| `--target-state` | `target-state.before.json` (empty destination) or `target-state.after.json` (after the restore) |
| `--journal` | `restore-journal.json` (the staging run names it `restore-journal.<restore D1 uuid>.json`) |

```bash
node --import tsx scripts/drills/restore-local.ts --with-faults --keep-backup <scratch dir> --record <scratch dir>/record.json
```

| Case (step 3 inputs) | Exit | Error codes |
| --- | --- | --- |
| Empty destination, no journal | 0 | none (warning `objects_missing_in_source`) |
| Restored destination, finished journal | 3 | `repeated_run`, `target_not_empty` |
| Export changed after the manifest was taken | 3 | `export_mismatch` |
| Manifest from another source database | 3 | `manifest_source_mismatch` |
| Journal `started` (interrupted run) | 3 | `interrupted_run` |
| Journal with an unknown phase | 3 | `unknown_target_state` |
| Destination state not observed (no target-state file) | 3 | `unknown_target_state` |
| Destination intent is the source's | 3 | `same_environment`, `shared_binding` ×5 |
| Destination labelled `production` | 3 | `target_is_production` |

The record is in
[2026-12-10-s01-handoff-dry-run.json](evidence/recovery-drills/2026-12-10-s01-handoff-dry-run.json).

- **Drill outcome:** `incomplete`, exit 1, naming only the object whose blob was
  deleted. The known scene and the shared asset reopened.
- **Leak check:** neither the CLI output nor the drill record contains any
  endpoint id, object key or email. Findings name the field and the cause.
  Affected objects appear as `sha256:<12 hex>`.
- **Kept directory:** it holds synthetic SQL and raw keys. It stays in scratch
  space and is never committed.
