# Dashboard and render queue (#13, #14)

## Scene stages (#13)

Each scene has a stage, stored in `scenes.stage` (migration
`0004_scene_stage.sql`, with a CHECK constraint and an index on
`(user_id, stage)`). The SceneGraph recomputes it on every accepted write, in
the same D1 update as the snapshot, so the dashboard never reads a stale stage.
`worker/services/stage.ts` derives it, checking in this order:

1. **Handed off:** a handoff package for the scene succeeded
   (`export_packages`, #20).
2. **Lit:** the scene has a light or fixture, or a stored daylight setting
   (`lens-arch.sun`). An empty lighting bar does not count.
3. **Dressed:** at least one object has an asset.
4. **Blockout:** the scene has objects.
5. **Brief:** otherwise.

`recomputeStage(env, sceneId, userId)` re-derives the stage outside the
SceneGraph. #20's packager calls it (through `markHandedOff`) when a package
succeeds, since that write does not pass through the SceneGraph, so the scene
moves to Handed off without waiting for its next edit.

## Dashboard

`/` redirects to `/dashboard`. The page has:

- A brief box with example briefs, discipline and project selects, up to six
  reference images (uploaded through `POST /api/assets`), the cost line, and
  "Start breakdown". That opens the New scene sheet with the brief filled in
  and starts the breakdown. A project is created only if the user has none.
  `N` focuses the brief; `⌘/Ctrl+Enter` in the brief starts it. That key is
  handled in the field rather than the shortcut registry, because the New
  scene sheet registers `mod+enter` (Draft blockout) while it is open. Before
  any priced call the sheet prechecks the brief: under 12 words it shows a
  checklist (length, place, something physical, scale) and sends nothing;
  only length blocks, the other items are keyword hints.
- A "Needs you" strip: failed jobs (superseded jobs excluded), live review
  links with no decision yet (not revoked or expired), and unresolved
  top-level review comments. Until #19's tables exist the last two read "Not
  available yet" rather than zero. Each count is a link: to the scene when
  one scene is affected, and failed jobs across several scenes to the queue
  filtered to failed. Up to four affected scenes are listed under each count,
  each a link to its scene.
- Filters by discipline, stage and handoff format with an "N of M scenes"
  count and Clear (`X`), and a card per scene with its footprint, object
  count, latest take, latest review decision, a five-step stage bar and the
  handoff formats written ("Handed off · —" when none). A failed scene list
  retries with `R`. With no scenes, the five stages are listed in order.
- Usage by scene, in credits, once #9's job columns exist.

Endpoints:

| Route | Returns |
| --- | --- |
| `GET /api/dashboard/scenes` | One `DashboardScene` per owned scene. |
| `GET /api/dashboard/needs-you` | `{ failedJobs, reviews, comments }`; `null` where the feature is not deployed. |
| `GET /api/usage/scenes` | Credits per scene, or `available: false`. |

## Render queue (#14)

`/queue` shows jobs as a tree grouped by scene, with a flat table toggle.

- A scene row shows counts by status, combined progress and total cost. It
  expands to one row per job: object, kind, quality, provider, status,
  duration, cost and triangle count ("not yet measured" for a finished job
  dress has not measured). Superseded jobs fold behind one "<n> superseded
  jobs" toggle per scene and are struck through when shown.
- The flat table has the columns ID, scene, mode, status and created. A failed
  row shows its reason.
- The filter bar stays in both views. The flat table filters by scene and
  status on the client; provider and kind are tree filters and are disabled in
  flat. A count line reads "<shown> of <total> jobs", and "Clear filters" shows
  while any filter is set.
- Empty ("Go to the dashboard"), filtered-empty ("No jobs match these
  filters."), loading ("Loading queue · filters kept"), error (with Retry in
  both views) and "not available yet" states are shown as such; a running job
  shows its status, a failed one its reason and a Retry button.
- A job opens a side panel with its status, reason, facts, and Request JSON /
  Logs / Outputs tabs (Copy JSON falls back to "Clipboard denied · the JSON is
  selectable"). Credits are platform estimates; provider USD cost, settled
  billing and provider gates read "unavailable" because the API does not
  return them.
- Retry, "Retry all failed" and the toolbar "Retry all eligible · n" ask for
  confirmation with the cost line first. Only failed, non-superseded jobs are
  eligible, matching the API. While a provider or kind filter is set, the
  group retries post each shown job to `POST /api/jobs/:id/retry` instead of
  the scene's retry-failed route, which would also retry the hidden jobs the
  estimate does not cover.
- Keys while `/queue` is mounted (registered in `client/src/lib/shortcuts.ts`,
  ignored while typing): T tree/flat, X clear filters, R retry the open or
  selected job (or reload after a load error), Shift+R retry all eligible,
  1/2/3 detail tabs, arrow keys move between rows and expand or collapse
  scenes and superseded groups, Enter opens the selected row.
- The tree polls only while a job is queued or running.

Endpoints:

| Route | Notes |
| --- | --- |
| `GET /api/jobs/tree` | Filters `scene`, `status`, `provider`, `kind`; `limit` ≤ 100; offset cursor. |
| `GET /api/scenes/:sceneId/jobs` | One scene's group; 404 for another user's scene. |
| `POST /api/scenes/:sceneId/jobs/retry-failed` | Rate limited as generation. Retries the scene's failed or interrupted, non-superseded jobs. |
| `POST /api/jobs/:id/cancel` | #159. Owner only (404 otherwise). Cancels a queued or running job; optional body `{ "reason": "…" }` (≤ 200 chars). Idempotent: a cancelled job answers 200 with the same state. Any other status answers 409. Rate limited with `RL_GENERATION`, like the other job mutations. |
| `GET /api/generate/jobs/:id/detail` | Request, outputs and timings for one job. |

The flat job list (`GET /api/generate/jobs`) now includes `sceneId` and
`sceneTitle` when jobs carry a scene.

### Stopped statuses and Cancel (#159)

Migration `0014_job_cancel_statuses.sql` widens the `generation_jobs.status`
CHECK with `blocked`, `interrupted` and `cancelled`, and adds a nullable
`status_reason`. Job, tree and flat-list responses carry `reason` only for
those three statuses, so other rows answer exactly as before.

- Retry: an interrupted job can be retried (single and scene retry); blocked
  and cancelled jobs cannot (`POST /api/jobs/:id/retry` answers 409).
- Cancel marks the row `cancelled` in one conditional UPDATE, then tells the
  job's Durable Object to stop polling, drop its enqueue recovery and cancel
  the provider task best effort. The queue consumer, the poller and every
  settle path act only on queued or running rows, so cancelled work is
  skipped and never overwritten.
- Credits: a queued job never started, so its recorded quote is released
  (`cost_credits` set to null) and usage never counts it. A running job keeps
  its quote, even before `provider_job_id` is written: the consumer may have a
  paid submission in flight. The consumer releases that quote only when it
  knows nothing reached the provider (cancelled before the call, input
  preparation failed, or the provider explicitly refused the submission). If
  the provider accepted it after the cancel, the consumer records
  `provider_job_id` on the cancelled row for reconciliation and asks the
  provider to stop the task, best effort. Whether the provider charges for a
  stopped task is the provider's. Because of that, the dashboard usage sum and
  Dress's `creditsSpent` still count a cancelled job that had already been
  claimed; reconcile those against the provider's invoices.
- `blocked` is terminal when an enqueued job loses provider permission,
  configuration or its recorded price. Dispatch is refused before the provider
  call. A queued job releases its estimate; an already submitted job retains
  its quote for reconciliation. Fix the prerequisite and request a new quoted
  generation rather than retrying the blocked row.
- `interrupted` is terminal when submission/polling may have been interrupted,
  the enqueue/retry budget is exhausted, or generation times out. Reasons are
  recorded in `status_reason`. Unknown paid outcomes are never automatically
  replayed. Inspect the provider before manually retrying: the previous task
  might still incur a charge. Explicit transient pre-acceptance rejections may
  retry within the existing bounded queue budget.
- Both the scene-scoped image-layout and split cancellation endpoints now use
  the common owner-only, idempotent cancellation service, while preserving their
  `{cancelled: true}` response and checking the scene/object/kind before mutation.
  Stopped layouts cease polling and split controls show the reason.
- A provider stage returned after cancellation is recorded for reconciliation
  and stopped best effort. Conditional progress and terminal writes cannot
  revive cancellation; a late completion cannot invoke its scene application
  hook. Already copied output bytes may remain under the job's private R2 prefix;
  their presence is not a succeeded job or an applied scene result.
- Queue UI: the status filter lists the new statuses; rows and the detail
  panel show the reason. The detail panel has a "Cancel job" button for queued
  or running jobs (a plain button in the Tab order, no shortcut key) that
  opens a confirmation with "Keep job" and "Cancel job". The confirmation starts
  on Keep job; Escape dismisses only the confirmation and restores its opener.
  Tab/Enter confirmation is covered in Chromium at 390 and 1280 pixels using
  synthetic local D1 jobs; this is not physical phone/assistive-technology evidence.
- Retry accepts only failed or interrupted rows with a complete stored request
  and no successor. Queued, running, succeeded, blocked and cancelled return 409.
  Provider gates and the current quote are revalidated before a new row is made.
  Concurrent retries share one continuation through `retry_of`; successful work
  uses the separate Regenerate action when another candidate is desired. Historical
  `failed` rows with the exact old `Cancelled` marker also refuse retry; their
  stored values are preserved without a backfill migration.

## Seams

The original #14 read adapter probes optional columns. #159 adds the migration
`0014_job_cancel_statuses.sql` and updates the queue/coordinator lifecycle. Apply
that existing migration before deploying the new Worker; this follow-up adds no
new migration. Every column #9 adds (`kind`, `scene_id`,
`object_id`, `quality`, `cost_credits`, `superseded_by`, `progress`,
`triangle_count`, `bbox_*`, `started_at`, `finished_at`, `request_json`,
`output_keys`) is probed with `pragma_table_info` before it is read. Missing
columns or tables are reported as `null` or "not available", never as zero.
The tests add these columns through a fixture
(`worker/test/fixtures/dress-columns.ts`), not a migration.

Retry needs #9's job service. `createApp(breakdownModel, jobServices)` accepts
`{ retry, estimate }`; until #9 passes them, scene-wide retry answers 503 and
the cost line reads "Estimate unavailable". The single-job Retry button calls
#9's own `POST /api/jobs/:id/retry` (202 with the new job; 409 if already retried or still running).

#19 (reviews and comments) and #20 (handoff packages) are read the same way:
by probing for their tables first, using the table and column names on those
issues' branches (`review_links`, `review_comments`, `review_decisions`,
`export_packages`). A scene card shows the latest review decision and the
kinds of its succeeded handoff packages. `worker/test/fixtures/review-tables.ts`
creates stand-ins for one test and drops them afterwards.

Migration numbers: `0004_scene_stage.sql` shares its number with #9's
`0004_generation_jobs_objects.sql`. D1 records applied migrations by file
name, so both apply; the stage migration only adds a column and an index to
`scenes` and does not depend on their order. It is not renamed, because a
database that already applied it under this name would try to apply it again.


## #159 validation and rollback

Focused Worker fixtures exercise simultaneous cancels, duplicate queue delivery,
pre-call cancellation/quote release, in-flight submission refusal/acceptance,
unknown outcomes, persisted poll interruption, late paid-stage identities and
completion storage races. Provider adapters are recorded: none of these checks
claims real cancellation/refunds at a paid provider. The browser fixture inserts
synthetic rows only into the disposable `--local` E2E D1 and sends no generation
messages; it verifies authentication, confirmation, persisted reasons and filters.

Keep migration 0014 and its existing row values during rollback. An older Worker
that predates stopped-state retry guards must not serve generation/retry writes:
its retry logic may accept statuses it does not understand. Use a compatible
Worker or disable those writes while rolling back. Never make a cancelled row
retryable by rewriting it to queued/failed as a rollback shortcut. Owner review,
migration application and deployment remain separate from local/CI evidence.
