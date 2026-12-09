# Recovery measures and drills (#131)

## Measures

`worker/services/recovery/consistency.ts` builds a read-only `RecoveryReport`
for the operations overview (#128) to display. It is not wired to a route here:
the admin overview is in review (#166), and the section is added there once that
lineage merges.

| Measure | Source | Notes |
| --- | --- | --- |
| Queue age by workload, failed exports | #166 `worker/services/admin/overview.ts` | Already in the overview; not duplicated here. |
| Retry continuations and failed jobs, last 24 h | `generation_jobs.retry_of`, `status` | |
| Dead letters | — | Not observable from the Worker: the dead-letter queue has no consumer. The report says so instead of returning 0. Read the depth in the Cloudflare dashboard. |
| Rows whose object is missing | Newest succeeded `generation_jobs` (output keys) and `export_files` | `HEAD` per key, bounded by `rowLimit` (200). |
| Objects with no row | R2 `users/` listing, bounded by `listLimit` (5000) | Only owned prefixes are checked: `models/`, `layouts/`, `worlds/<object>/<job>/`, `exports/<package>/`, and project files `projects/<project>/files/<sha256>` (#152; the project must exist and belong to the user in the key). User uploads are never reported as orphans. |

The report holds counts and opaque row/job/package ids, never an R2 key, user
id, prompt or title. Each bounded check says when its bound cut it short.

## Drills

The drills ran **locally on disposable state with synthetic data**. Staging
drills need a staging environment with its own resources (see
`docs/deployment.md`); none is authorized yet, so they remain to be done by the
owner. Disaster recovery is **not** certified by these records.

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

1. Seeds a source Worker (fresh local state): user, project, scene, and an uploaded asset set on a scene object.
2. `wrangler d1 export` the database. Writes an R2 manifest (key, size, SHA-256) of every key D1 references.
3. Imports the export into an **empty** second state directory and copies each manifest object.
4. Starts the restored Worker, signs in with the seeded credentials, reopens the scene and downloads the asset.

It passes when revision, title, object asset and asset bytes match. `--skip-r2` is the negative control: restoring D1 alone must fail on the asset check (404).

The executable is **local-only**. It rejects `--remote`, `--env`, unknown or
incomplete flags before creating state. `--help` performs no drill. Both Workers
use OS-assigned ports and must announce readiness from their own subprocess;
an existing localhost response cannot be mistaken for the disposable Worker.
The record's environment remains local even if remote credentials are present
in the caller's shell; `prepareLocal` removes those credentials and bindings.

Staging is a separate owner operation, not a `--remote` mode of this script.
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
