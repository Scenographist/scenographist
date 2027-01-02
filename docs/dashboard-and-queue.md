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

## Studio home (dashboard)

`/` redirects to `/dashboard`, headed "Studio" (`client/src/pages/dashboard.tsx`).
Each part is read alone: one that fails gives its reason and a Retry and hides no
other. The page has, in this order:

- "Pick up where you left off": the scene saved last with its plan, project,
  revision and what waits in it. The counts are those of Needs you. A proposal is
  named when one of the three newest sessions, the list the side menu reads, has
  one waiting for this scene.
- "Describe a new scene" (`components/dashboard/start-row.tsx`): one row with
  Attach, Voice, Draw and Continue. Continue opens the New scene form with the
  words, Voice and Draw open it there. It is the short form of the brief box
  below and holds no text of its own, so there is still one kept draft.
- Needs you, only while something waits. With nothing waiting it is under Scene
  options.
- Projects (`components/dashboard/project-gallery.tsx`): the six used last, with the
  last scene's floor to scale, Rename, Mark completed (then Mark active, or Mark draft with nothing in it) and Delete. "All projects"
  (`?show=projects`) opens all of them in the same place, the newest change first,
  with a search by name, category and status filters, a grid and a list layout,
  and New project.
- Recent scenes, then All scenes (`?show=scenes`) with its search and three
  filters, Scene options (cost per scene) and Recently deleted. "All projects" and
  "All scenes" change between the two long lists.
- Both long lists are read 24 at a time (`hooks/use-paged-list.ts`, #1089). "Show
  more" adds the next 24 and says how many of how many are shown. The server
  searches, 250 ms after typing stops, and filters. All counts are the server's
  totals, so they are of the whole list. A scene edited between two pages is not
  shown twice; when the count then does not add up, the rows that are shown are
  read again. Leaving the page and coming back reads one page. Opening the home
  sends nine requests, two of them for these lists.
- `?show=` also brings that list's heading to the top and gives it the focus, until
  the person does something, also when that is before the list has arrived.
- With no scene, Try a sample, Start blank and From brief take the place of
  Resume. With no project either, the row asks "What do you want to make?" above
  them and its button opens the free review. An earlier empty answer is read again
  first, and a failed list never counts as empty.

`/projects` opens the home on all projects and `/studio` opens the home. Both keep
the rest of their query and replace themselves, so Back does not return to them.
`/projects/new`, `/projects/:id` and `/studio/:id` are pages of their own. Signing in
with Google or X and coming back from Stripe open the plain home, `/dashboard`.

In detail:

- "More brief options" (`F`) puts the full brief box in the row's place, with
  example briefs, discipline and project selects, up to six
  reference images (uploaded through `POST /api/assets`), the cost line, and
  "Review brief · free". That opens the New scene sheet on its review with the
  brief filled in (`docs/free-breakdown-authoring.md`), and sends nothing. A new
  project is created only when the sheet first sends something.
  `F` focuses the brief; `⌘/Ctrl+Enter` in the brief opens the review. That key is
  handled in the field rather than the shortcut registry, because the New
  scene sheet registers `mod+enter` (Open the scene) while it is open. The
  review lists the brief checks that did not pass (length, place, something
  physical, scale). They are keyword hints; under 12 words only its paid
  button is off, and nothing else.
  The project line, the reason the review waits and its button stay in view at the
  bottom of the brief while its text scrolls, except in a window under 500 px
  high, and a control above scrolls clear of them when the keyboard reaches it.
  What is typed here or in New scene, with its details, references and project, is
  kept in this browser under the signed-in account (`client/src/lib/kept-brief.ts`,
  #514; `docs/brief-drafts.md` says how the two share it): a reload
  brings them back, no other account reads them, and they go once a scene is
  made from the text or the person clears it. A reference image the scene did not
  receive stays. Two tabs share the one draft: the last edit is kept, and the
  other tab says its text is not. Save draft, in the saved-draft
  options, is still what reaches another device.
- A "Needs you" strip: failed jobs (superseded jobs excluded), live review
  links with no decision yet (not revoked or expired), and unresolved
  top-level review comments. Until #19's tables exist the last two read "Not
  available yet" rather than zero. Each count is a link: to the scene when
  one scene is affected, and failed jobs across several scenes to the queue
  filtered to failed. Up to four affected scenes are listed under each count,
  each a link to its scene.
- Under the counts, an itemised list (#163), newest first, with a relative
  time and one action per item: failed jobs "Open queue" (the queue filtered
  to failed), live review links awaiting a decision and unresolved comments
  "Open review", and decisions waiting on you "Open review" (changes
  requested) or "Open in Studio" (approved). A fourth tile counts those
  decisions: a scene's latest decision while it is on the scene's latest take,
  dropping an approved scene once it is handed off. With no items the list
  reads "Nothing waiting on you." Eight items show; "Show all n" lists the
  rest. The server returns at most the newest 50 items of each kind
  (`itemLimit`); each kind's count, and its per-scene counts, stay exact. A
  kind with more than 50 has `truncated: true`, and the list says so above
  the items ("Only the newest 50 of 73 failed jobs are listed."). Otherwise counts
  equal the item totals by kind. Each kind's count and items come from one
  statement (window `COUNT(*) OVER ()` beside `ROW_NUMBER()`, keeping the
  newest 50 plus one row per scene for the breakdown), so a job failing
  mid-request cannot split them. Item reads take only the columns the item
  shows, and comment bodies, decision notes and job errors only up to the
  140 characters the item text keeps.
  `failedJobs` and its `failed_job` items include interrupted jobs (#159),
  which can be retried, labelled "Job interrupted" and linked to
  `/queue?status=interrupted`. Blocked and cancelled jobs are not listed,
  nor legacy failed rows with error `Cancelled` (cancelled by the owner). Item
  text uses `status_reason` when the column exists, falling back to `error`.
- Filters by discipline, stage and handoff format with an "N of M scenes"
  count and Clear (`X`), and a card per scene with its footprint, object
  count, latest take, latest review decision, a five-step stage bar and the
  handoff formats written ("Handed off · —" when none). When the server
  reports review status (#163) the card also reads "In review" (a live link
  with no decision), the latest decision, or "No review link", with open and
  out-of-date pin counts and the decider, decision time and note. Open pins
  are counted in SQL; out of date reads, per distinct (take, scene, object)
  of open object pins, only that object from the pin's take and from the
  scene's latest take (`json_each` over the snapshot in D1), so no comment
  bodies or whole snapshots are loaded. "Open review"
  opens Studio's share sheet focused on its Review section (decisions and open
  pins from `GET /api/scenes/:id/review`, refetched each time it opens,
  `?review=1`); "Share a take" opens
  the share sheet (`?share=1`). The title is then the Studio link, since links
  cannot nest; without review status the whole card stays the link. A failed scene list
  retries with `R`. With no scenes, the five stages are listed in order.
- Usage by scene, in credits, once #9's job columns exist.

Endpoints:

| Route | Returns |
| --- | --- |
| `GET /api/dashboard/scenes` | With `limit`, a `DashboardScenePage`: a page of the scenes that match `q`, `discipline`, `stage` and `format`, the `cursor` of the `next`, the `total` and the `formats` of all scenes. Without it, one `DashboardScene` per owned scene; `review` (#163) is `{ state: in_review\|decided\|no_link, decision, decidedBy, decidedAt, note, openPins, outOfDatePins }`. `revision`, `currentTake` and `approvedTake` (`{ id, name, thumbnailUrl }` or `null`) say where the scene stands; `thumbnailUrl` is `null` until the Takes panel has drawn that take. `?project=` keeps the scenes of one project; a project that is not yours answers 404. |
| `GET /api/dashboard/needs-you` | `{ failedJobs, reviews, comments, decisions, proposals, items, itemLimit, unreadNotices }`; `null` where the feature is not deployed. Each kind is `{ count, scenes, truncated }`: `count` exact, `truncated` true when the kind has more than `itemLimit` (50) items. `items` (#163): the newest `itemLimit` per kind, `{ id, kind: failed_job\|review\|comment\|decision\|proposal, text, sceneId, sceneTitle, at, target: queue\|review\|studio, href }`, the caller's only. |
| `GET /api/dashboard/scene-titles` | The id and title of every owned scene, newest first, for Commands and the side menu. |
| `GET /api/usage/scenes` | Credits per scene, or `available: false`. |

## Project page

`/projects/:id` (`client/src/pages/project.tsx`) lists the project's scenes
first, from `GET /api/dashboard/scenes` filtered by project, then its newest
files, its conversations, and links to its tasks, estimates and instructions.
Each part is read alone: one that fails gives its reason and a Retry and hides
no other. "No scenes in this project" shows only after the list was read.

Messages, outputs, parameters and saved versions are at
`/projects/:id/conversations`. `?chat=` opens one conversation and
`?instructions=1` opens the project's title and instructions, once. That dialog
reads them again when it opens and sends only what was changed. Draw goes there
after Generate, because the message box reads the text Draw leaves.
`/tasks?project=` shows one project's tasks.

## Renders (#14)

`/queue` is titled Renders and starts with two plain lists:

- **Not finished:** failed, interrupted, blocked, waiting and running jobs, with
  the reason, what the account's record says was charged, Try again (after a
  price confirmation) and Cancel. It is the first page of the job tree; when
  there are older scenes it says so and gives no count. Cancelled and replaced
  jobs are only in the details.
- **Finished:** the results among the newest 50 jobs, which is all
  `GET /api/generate/jobs` returns. A picture shows itself; anything else shows
  its kind.

A job without a charge record reads "Charge not recorded", never "not charged".
Try again sends the price shown (docs/credit-lifecycle.md) and asks again when
the price changed.

Everything below is under **All job details**, which opens by itself when the
address has a `status`. Its keys work only while it is open. It shows jobs as a
tree grouped by scene, with a flat table toggle.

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
  eligible, matching the API. The group retries name exactly the shown jobs with
  their prices, so a job hidden by a filter, or one that failed since, is never
  sent under an estimate that does not cover it. A message names the jobs that
  started and those that did not, with the reason.
- Keys while All job details is open (registered in `client/src/lib/shortcuts.ts`,
  ignored while typing): T tree/flat, X clear filters, R retry the open or
  selected job (or reload after a load error), Shift+R retry all eligible,
  1/2/3 detail tabs, arrow keys move between rows and expand or collapse
  scenes and superseded groups, Enter opens the selected row.
- The unfiltered first page of the tree polls while it has a queued or running
  job, whatever the filters or view, so Not finished stays current. A filtered
  tree or a later page also polls while it shows one.

Endpoints:

| Route | Notes |
| --- | --- |
| `GET /api/jobs/tree` | Filters `scene`, `status`, `provider`, `kind`; `limit` ≤ 100; offset cursor. |
| `GET /api/scenes/:sceneId/jobs` | One scene's group; 404 for another user's scene. |
| `POST /api/scenes/:sceneId/jobs/retry-failed` | Rate limited as generation. Retries the scene's failed or interrupted, non-superseded jobs, or only `jobs: [{ id, price }]`. Price, balance and limits are checked for all of them first, together with `later`: the jobs of a run's other scenes, which are only checked here and sent in requests of their own. |
| `POST /api/jobs/:id/cancel` | #159. Owner only (404 otherwise). Cancels a queued or running job; optional body `{ "reason": "…" }` (≤ 200 chars). Idempotent: a cancelled job answers 200 with the same state. Any other status answers 409. Rate limited with `RL_GENERATION`, like the other job mutations. |
| `GET /api/generate/jobs/:id/detail` | Request, outputs and timings for one job. |

The flat job list (`GET /api/generate/jobs`) now includes `sceneId` and
`sceneTitle` when jobs carry a scene, and each job's `kind` and `charge`.

### Late files and Choose (#547)

- If a job is cancelled or fails while its files are being copied, the files
  are removed. The job's Durable Object lists each file before writing it and
  retries the removal every minute, up to 240 times. `/status` on that object
  lists files still owed. Files named by the job's row are never removed.
- Choose sends the scene revision being compared. If the scene has moved on, or
  a newer attempt replaced the result, it answers 409 and the scene is
  unchanged. Choosing a result that is already on the object writes nothing.
- Rolling back the Worker is safe: stored jobs and scenes keep their format. A
  removal still owed at that point is not retried by the older Worker.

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
- Nothing in this change sets `blocked` or `interrupted` yet; the queue
  filters, labels (warning intent), reasons and retry rules are ready for the
  code paths that will.
- Queue UI: the status filter lists the new statuses; rows and the detail
  panel show the reason. The detail panel has a "Cancel job" button for queued
  or running jobs (a plain button in the Tab order, no shortcut key) that
  opens a confirmation with "Keep job" and "Cancel job".

## Seams

This work does not alter `generation_jobs`, `worker/queue.ts` or
`worker/durable/GenerationJob.ts`. Every column #9 adds (`kind`, `scene_id`,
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


## Dashboard acceptance replay (#163)

The implementation landed in #171. The combined browser regression in
`tests/e2e/dashboard-needs.spec.ts` reuses it through real authenticated APIs
and disposable local D1, with two independently registered owners at 1440×900
and 390×844. Each starts with a failed job, an undecided live review and an
approved review: exactly three initial items, exact count parity by kind, and
no other owner's items or scene access. It exercises the empty state before
publishing the reviews, all three item destinations, and the scene-card share
and review actions, decision author/time/note and pin status after a new take.
Adding a pin intentionally adds a fourth item; the second owner remains at
three. Existing capped-list tests retain exact totals and explicit truncation.

The failed job is a finished fixture row inserted only into the harness's local
D1. The tests never create/enqueue/retry/cancel a generation job, call a provider
or change Files/Queue lifecycle behavior. Review links, decisions, pins, scene
edits and takes use the existing APIs. No migration is needed.

```sh
npm run check
npm run test:worker -- worker/test/dashboard.test.ts --maxWorkers=2
npm run test:client -- client/src/components/dashboard/needs-you.test.tsx client/src/pages/dashboard.test.tsx client/src/pages/queue-dashboard.test.tsx --maxWorkers=1
SCENOGRAPHIST_E2E_PORT=50660 npx playwright test tests/e2e/dashboard-needs.spec.ts tests/e2e/dashboard-review.spec.ts --max-failures=1
```

The queue destination is its existing owner-scoped failed-status view, not a
new scene/job deep link. Queue and Files lifecycle implementation remains with
S03. Synthetic desktop Chromium checks do not constitute physical-phone or
spoken assistive-technology acceptance. Private artwork and runtime traces are
not published as evidence.

## Notices (#1093)

`notifications` (migration 0108) keeps one row per event for the account that
owns the scene. It holds ids only; the words are read from the comment,
decision or job when the list is read. Reviewers have no route to it, and
nothing is emailed.

`notify(env, {userId, kind, sceneId, takeId, subjectId, eventKey})` in
`worker/services/notifications.ts` writes all but the last kind. A second call
with the same `eventKey` for the same account writes nothing. It never throws,
so the review, job or payment it reports is not affected if the notice is
lost. The notice of a failed payment is stored in the webhook's own
transaction, so a retried or raced delivery cannot lose or double it.

| Kind | Written when | Event key |
| --- | --- | --- |
| `review_comment` | a reviewer comments or replies | `review_comment:<id>` |
| `review_decision` | a reviewer decides | `review_decision:<id>` |
| `job_succeeded`, `job_failed` | a generation job ends, but not when its owner cancels it | `job:<id>:<status>` |
| `invoice.payment_failed` | Stripe says the plan became `past_due`; not again while it stays so | `payment_failed:<when it first failed>` |

Export packages do not write notices.

| Route | Purpose |
| --- | --- |
| `GET /api/auth/user` | `waiting: {notices, proposals}`, the two counts, or null when they cannot be read. A page asks for a list only when its count is not 0, it is shown, or the person comes back to the tab, because every request counts toward the account's 100 a minute. |
| `GET /api/notifications` | The newest 50, `unread` and `cursor`. With `?since=<cursor>`, the next 50 after it, oldest first, so a client that was away misses none. |
| `POST /api/notifications/:id/read` | Mark one read. 404 for another account's. |
| `POST /api/notifications/read` | `{through}`: mark all read up to that `seq`. |

`GET /api/dashboard/needs-you` carries `unreadNotices`. The app reads the list
again on focus, on reconnect and when an open Studio hears of a job or review.
Notices go with the account or scene they belong to. How long read notices are
kept is not decided; nothing removes them yet.
