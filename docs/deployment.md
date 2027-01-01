# Deployment preflight and operating runbooks

Status: configuration and local engineering checks, not a production deployment. No resources, DNS, paid jobs, GPU hosts or model access were created by this work. The dated [account observation](../deployment/audit-2026-12-08.json) found no identifiable Scenographist resources in the examined connected account. Other names/accounts remain unverified. The checked-in remote environments deliberately retain invalid IDs, an empty public origin and no public route. They cannot pass remote preflight.

The project uses pinned Wrangler 4.171.1, a Worker at `worker/index.ts`, Workers Static Assets, D1, R2, one source Queue plus its DLQ, four SQLite Durable Object classes, and seven rate-limit bindings. The retained Express server is not the deployment target. Existing CI validates code and artifacts; it does not deploy. The deployment CI job has no Cloudflare credentials and runs only tests, dry-run packaging and disposable local services.

## Preflight contract

```sh
npm ci
npm run preflight -- --target local --json
npm run preflight -- --target preview --intent deployment/preview.local.json --json
npm run preflight -- --target production --intent deployment/production.local.json --online --json
npm run test:deployment
```

Start an owner-reviewed intent from [intent.example.json](../deployment/intent.example.json). Set the exact target, account, Worker, D1 UUID, bucket, source Queue, DLQ and HTTPS origin. Populate the matching **named environment** in `wrangler.toml`; never copy production resources into preview. A login's default account is insufficient. Preview also sets runtime `ENVIRONMENT="production"` so session/OAuth cookies use Secure. Named environments intentionally omit AI until model/access/terms are approved. This is a persistent separate preview Worker, not an assertion that automatic PR Previews are configured or private.

Exit codes: **0** means local configuration passed, or selected remote metadata checks passed; **1** means blocked/invalid; **2** means configuration passed but remote readiness was not checked. JSON contains stable codes, fields and messages, never input values, secret values, raw API/parser errors or unrelated resource names. Migration content is represented by a SHA-256 digest. Unknown/malformed configuration is rejected against the installed Wrangler schema before project checks.

`--online` requires `CLOUDFLARE_API_TOKEN` through a protected environment/key store, never an argument or committed file. Use account-scoped read access for Worker settings/secret **names**, D1, R2, Queues, Workers domains/subdomain, Cloudflare Pages (when the intent names a `pagesProject`) and optional AI Gateway metadata. No inference or PUT/PATCH/DELETE request exists in the online checker. The one thing it sends besides GET is a fixed SELECT on the database's schema and its list of applied migrations, through `wrangler d1 execute`; it reads no table that holds people's data. Failed/unauthorized/incomplete inventories do not establish absence. API reads have per-request and overall time/JSON/page budgets. It verifies resources and deployed binding identities, not actual GPU access, performance, provider quality or complete disaster recovery.

`--secret-names PATH` accepts a JSON array of known names or Wrangler's `{name,type}` records. It never accepts values. Online checks use actual API secret metadata plus keys in the planned protected upload; a stale names-only file cannot establish live presence. For an owner-authorized initial deployment, the intent must explicitly set `newWorker:true`; `--secrets-file PATH` must name a protected JSON object containing the actual nonempty secret strings. The tool retains only their names for reporting, and passes the **file path**, not values, to Wrangler. It never expands dotenv interpolation. Initial Worker absence is then a visible warning, not proof that a Worker exists. Existing Worker binding mismatches remain blocking; deliberate resource migrations need a separately reviewed transition rather than a force override. Clear `newWorker` after bootstrap and verify again.

Use `--capabilities breakdown,vision,world,sam3d,segmentation,cad,meshy,tripo` to require particular features. Unconfigured optional features remain visible warnings, not advertised capabilities. Configured provider credentials/AI bindings must have register clearance and relevant prices. Tripo object use does not invent a segmentation product price. Historical runtime `shipped` exceptions do not constitute deployment clearance. Zoo is explicitly unavailable as an executable text-to-CAD provider; local strict parametric STEP is a separate implementation. No register/price row is changed by preflight. Public metadata is not live inference acceptance.

OAuth id/secret and Stripe API/webhook pairs are checked. `PUBLIC_ORIGIN` is required remotely and cannot contain credentials, path, query or reserved/local hostnames. AI Gateway is optional; a supplied id needs an AI binding and account metadata verification. Review its logging/cache/data policy separately. Namespace IDs are separated within this config; confirm account-wide quota namespace ownership before adopting the suggested numeric values.

## Security headers

Pages and API answers get their headers in two places, because pages are static files that never reach the Worker (#1266):

| Served | Set in | What it does |
| --- | --- | --- |
| The app shell and static pages | `client/public/_headers` | Only the app's own scripts run, no other site can frame it, and it connects only to its own origin |
| API answers, uploaded and generated files included | `worker/index.ts` | No script, form or frame works in them. The OAuth consent page keeps its own stricter policy |

- **Adding something from another host** (a script, font, map or analytics service) is blocked until `_headers` allows it. The browser tests run with these headers, so they show it first.
- **`eval` stays off.** The KTX2 texture transcoder needs it, so its worker (`basis.worker.ts`) has a rule of its own.
- **The release smoke test** reads the headers the host really sends, prints them, and stops with `SMOKE_PAGE_HEADERS` if one is missing. The first release after this change must therefore include the front end.

## Local development

```sh
npm ci
npm run db:migrate
npm run db:seed             # disposable local development data only
npm run dev
npm test
npm run check
```

`npm run dev` builds the client and uses a temporary, local-only Wrangler config. It excludes AI and third-party/service credentials, all remote-binding switches and public routing; a private temporary signing key supports local signed grants. No root `.dev.vars` is copied. Local D1/R2/DO state persists under `.wrangler/state`; restarting rotates the development signing key; database-backed login sessions retain their stored expiry. Populate real provider secrets only in an owner-approved remote environment after readiness gates, not to make the default local loop work. Direct raw Wrangler use can access remote AI, so it is not the default developer command.

Secrets files are ignored by Git; `.dev.vars.example` contains no usable value. Do not prefix a secret with `VITE_`, which exposes it to the browser build. Local checks do not prove remote account/resource state. The CI smoke initializes disposable local D1, exports/restores a witness row and boots the compiled Worker against the restored database, with no AI binding. It then requires the build id, entry script digest and deep-link shell of the local `dist/public/build.json` (Runtime smoke, below).

## Preview deployment

This section is an **owner operation after explicit resource/hosting authorization**. It was not executed by S08.

1. Choose the account and isolated preview resource names/region, access policy and cost limits. The resource names in the repository do not prove provisioning. Provision D1, private R2, source Queue and same-jurisdiction DLQ through the owner's normal approved process; record actual identifiers in config and intent. Do not rely on automatic provisioning from omitted IDs.
2. Choose a real preview HTTPS origin. If using workers.dev, use the selected account's actual subdomain and explicitly set `workers_dev=true`. Otherwise review a Custom Domain/route and DNS authorization first. URLs are public unless an access policy protects them; separate binding names are not access control. Zone route-only origins need separate owner verification; this preflight verifies Custom Domain or workers.dev assignment.
3. Keep AI absent and unsupported providers unconfigured for a core preview. Any enabled provider needs its own owner gates below. Prepare a unique random session signing key using a secret manager or protected file, never shell arguments. Restrict local files to the operator (`chmod 600`); do not reuse production secrets.
4. Apply/verify schema as below, review history, run preflight, then perform the explicitly targeted deployment. For a new Worker the reviewed bootstrap intent and protected secrets file are required.

```sh
npm run preflight -- --target preview --intent deployment/preview.local.json --secrets-file deployment/preview.secrets.json --online
npm run deploy -- --target preview --intent deployment/preview.local.json --secrets-file deployment/preview.secrets.json --online
npm run smoke:deployment -- https://OWNER_APPROVED_PREVIEW_ORIGIN production
```

The deploy entrypoint builds then invokes only the explicit config/environment/Worker/account. It rejects implicit/local targets, pins account/name even if ambient environment variables disagree, suppresses raw subprocess output and performs no provisioning subcommand. An explicitly declared first deploy creates the selected Worker. A successful command still needs deployed-version/binding review and runtime smoke. Retrieve deployment metadata with the same `--env`/`--config` for the change record; never infer a URL/version from a suppressed log.

## Production deployment

Production's front end is a Pages project that passes `/api` to the Worker, so the Worker has no route and `workers_dev` stays off. Name that project in the intent as `"pagesProject": "scenographist"`. The online check then confirms that the reviewed origin is active on that project, that its production branch is `main`, that its live deployment has Functions and that its production `SCENOGRAPHIST_API` binding names this Worker. It refuses an origin that a Worker has as its own domain, and a config that gives the Worker a route, which would take traffic away from Pages. The first release has its own steps in [first-release-runbook.md](first-release-runbook.md).

Start with a reviewed, clean commit whose CI passes. Review pending security integration evidence (#87–#89) before enabling paid provider jobs; this preflight does not merge those PRs. Use production-specific resources/secrets and an independently reviewed production intent. Reconcile desired config with existing dashboard state before deployment; Wrangler can replace vars/routes. Do not modify production DNS or create paid resources under this runbook without explicit owner authorization.

Record the existing Worker version, D1 bookmark/export, asset manifest and in-flight provider-job inventory. Reconcile/hold jobs before changing credentials or code that might resume queued work. Run the same preview smoke first, then the production preflight and explicit operator deployment:

```sh
npm run preflight -- --target production --intent deployment/production.local.json --online
npm run deploy -- --target production --intent deployment/production.local.json --online
npm run smoke:deployment -- https://OWNER_APPROVED_PRODUCTION_ORIGIN production
```

A production deploy gives its build the origin from the intent, and only then does the build write `sitemap.xml` ([help-articles.md](help-articles.md#what-is-public)). `client/public/_redirects` moves `/guides` to `/knowledge` with a permanent redirect, which browsers remember: after a rollback to a build without `/knowledge`, people who followed it signed out see the sign-in form there.

Use `--secrets-file` only for an explicitly reviewed secret change/initial Worker. A read-scoped token passing preflight does not prove deployment write permission. CI does not contain such a token or a deploy trigger. GET-only smoke checks health's environment, anonymous API denial, the application shell, the build id, the entry script and a hydrated deep link (see "Runtime smoke" below); it does **not** register users, write data, call models, submit provider tasks or establish complete binding/provider functionality. Owner-approved authenticated preview acceptance is separate. Review error rates, queue state and resource telemetry before ending the change window.

## Runtime smoke (#474)

`npm run smoke:deployment -- <origin> [environment] [--build <build.json>] [--static-only]` passes only when the origin serves **the build that was just deployed** and that build runs. It compares the deployment with the local `dist/public/build.json` that `npm run build` (and so `npm run deploy`) wrote, so run it from the checkout that deployed.

**How the build id is exposed.** `vite build` seals the client build (`scripts/deployment/build-manifest.ts`): it hashes the entry script that `index.html` loads, writes `<meta name="scenographist-build" content="<id>">` into the shell and writes `build.json` next to it. Workers Static Assets serves it at `GET /build.json`:

```json
{ "contract": "scenographist.build/v1", "buildId": "46a6b9d02d1de601", "entry": "/assets/index-….js", "entrySha256": "<64 hex>" }
```

The id is `SCENOGRAPHIST_BUILD_ID` when set at build time (1-64 letters, digits, `.`, `_`, `-`; for example a commit), otherwise 16 hex characters derived from the shell and the entry digest. `/api/health` does not name the build: the Worker and its assets are one deployed version, so the static file identifies the deployment. The file holds no secret.

| Check, in order | Failure code |
| --- | --- |
| `/api/health` answers 200 with `status: "ok"` | `SMOKE_HEALTH` |
| health reports the expected environment | `SMOKE_ENVIRONMENT` |
| health does not report `schema: "behind"`, meaning the database lacks a migration this Worker was built with | `SMOKE_SCHEMA` |
| anonymous `/api/projects` is 401 | `SMOKE_ANONYMOUS_API` |
| the root is the application shell (mount element and one module script, HTML comments ignored), not a maintenance or placeholder page | `SMOKE_SHELL` |
| the root's answer carries the content policy and the other security headers (#1266) | `SMOKE_PAGE_HEADERS` |
| `/build.json` and the shell both name the expected build id | `SMOKE_BUILD_ID` |
| the shell and the deployed `build.json` name the expected entry exactly (no query or fragment), and its bytes have the expected SHA-256 | `SMOKE_STALE_BUNDLE` |
| the entry is served 200 as JavaScript and is not empty; in the browser, no uncaught error occurs while the page loads, even when something was rendered | `SMOKE_BROKEN_SCRIPT` |
| a deep link (`/projects`) returns the same shell | `SMOKE_DEEP_LINK` |
| headless Chromium opens the deep link and the application mounts into a rendered (not hidden or removed) `#root` | `SMOKE_NOT_HYDRATED` |

Each failure prints `ERROR <code>: <fixed message>` and exits 1; URLs, response bodies and exception details stay suppressed. The browser step uses Playwright's Chromium (`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` is honoured) and aborts every non-GET request the page attempts. Without a browser the smoke fails with `SMOKE_HYDRATION_UNAVAILABLE`; `--static-only` leaves the browser out explicitly and the output then says hydration was **not** run. A script that has the right digest but throws at runtime is caught only by the browser step. Called from code, `smoke()` runs the browser step unless `hydrate: null` is passed; leaving the field out does not skip it.

The static checks read the HTML with patterns, not a browser. A page that keeps a `#root` and the module script but replaces its content from another script passes them; only the browser step can see that, which is why it is the default and runs in CI. Scripts other than the entry are not rejected, because a host may add its own to the HTML.

`scripts/deployment/smoke.test.ts` (in `npm run test:deployment`) runs the smoke against a local stub server: a correct deployment passes, and a maintenance page at the root, a stale bundle, a broken script, the wrong build id and the wrong environment each fail with their own code. The five real-browser cases (hydrates; throws; mounts nothing; renders then throws; hidden `#root`) run when `SCENOGRAPHIST_SMOKE_HYDRATE=1` or `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` names a Chromium, and are skipped otherwise. `scripts/deployment/ci-smoke.ts` runs the same smoke against the compiled local Worker; it is static-only unless `SCENOGRAPHIST_SMOKE_HYDRATE=1`, and says which. The `deployment-preflight` CI job installs Chromium and sets `SCENOGRAPHIST_SMOKE_HYDRATE=1`, so there the browser cases cannot be skipped and the compiled Worker's deep link must hydrate.

### Deep readiness check

`/api/health` says only that the Worker answers. `GET /api/ready` asks what a request depends on: one fixed database query, a storage listing of at most one object, whether the queue is bound (nothing is sent to it), and whether every hourly job except the operator alerts has worked in the last 2 hours 10 minutes. Each check has a 2 second limit. One deleted item that cannot be removed makes every deletion sweep count as failed, so after that time the endpoint reports a failure until the item is fixed, although the app itself works.

- It is closed by default. Until `READINESS_SECRET` is set with `wrangler secret put READINESS_SECRET` (32 characters or more, random), it answers 404.
- The caller sends the same value in the `X-Readiness-Secret` header. A missing or wrong value is a 401. The value is never accepted in the address.
- All ok is a 200; any failure is a 503. Both carry `status`, `environment`, `timestamp` and `checks.database`, `checks.storage`, `checks.queue`, `checks.schedule`, each with `status` (`ok` or `failed`) and `durationMs`. No error text, resource name or setting is included.
- It spends the ordinary request limit, so probe it about once a minute, not faster.
- Like `/api/health`, it is not counted in request telemetry, including refused calls. A 503 here is the probe's report, not a request error, so watch the probe's own result.

Setting the secret is an owner step and has not been done in any environment. Nothing calls this endpoint yet: the outside probe and status page are separate work. The runtime smoke above does not use it.

### Draw and Voice accessibility readback

Run the same Chromium check against a served `main` build and the deployed preview to compare their public build IDs and accessibility states. Pass the expected public build ID when it is known.

```bash
node --import tsx scripts/deployment/draw-voice-accessibility.mjs https://OWNER_APPROVED_PREVIEW_ORIGIN EXPECTED_BUILD_ID
```

Sketching and speaking a brief are part of New scene (#155), and the old `/draw` and `/voice` addresses open it there: `/draw` with the sketch board over the brief, `/voice` on the brief with Voice in focus. The check verifies both shells and entry bytes against the public manifest. It reads Chrome's computed accessibility tree at 1440 × 900 and 390 × 844 for the board's rail and for Attach, Voice, Draw and Clear on the brief, including tool selection, the note before the first recording and the recording state. A synthetic stroke exercises keyboard Undo and Redo, and Add to brief is enabled only while there is a stroke. A brief typed after a recording stays in the field. Use `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to select an installed Chromium binary.

The browser uses a fresh context with synthetic account and microphone fixtures. Application API access is intercepted: reads get empty fixtures, and any request that is not a read is stopped and fails the check, because none of these steps may send anything. The JSON report records only release identity and control names and states. It describes the served client with synthetic state. Real account, microphone and assistive-technology acceptance require their own observations.

### Public Help readback

```bash
node --import tsx scripts/deployment/guide-links.mjs https://OWNER_APPROVED_PREVIEW_ORIGIN EXPECTED_BUILD_ID
```

Without an account, it presses Help in the header and the footer, opens every exhibition chapter and checks its heading, at 1440 × 900 and 390 × 844. It also checks that `/help` leads to `/knowledge`. It first compares the build with the public manifest, and lets through only reads from that origin. It does not check Help after signing in.

## Reviewer connections during rollout

SceneGraph stores each review connection's authenticated link/grant deadline in
its hibernation attachment and schedules the earliest expiry with its existing
Durable Object alarm API. Owner connections do not acquire reviewer leases. No
D1 migration or new binding is needed. After deploying the lease correction,
legacy reviewer attachments without this metadata are closed and must reopen the
link through HTTP authentication. Current unprotected links with no expiry remain
unlimited; expired password grants can be unlocked again after reopening.

Verify automatic idle expiry, revocation and removal of the open viewport on the
authorized preview, including after hibernation. Scene deletion and the last
reviewer leaving clear the deadline. Rolling back to code before this correction
restores the expired-socket gap; account for that access-control behavior when
choosing a rollback or forward fix. Local/runtime tests do not perform a remote
rollout or establish account readiness.

## Database initialization and migration history

Local migrations use `--local`; every remote command must name the binding/config/environment/account. Compare the reviewed migration digest and full filenames with the target's actual `d1_migrations` history. Two historical files have numeric prefix `0004`; fresh local application includes both, but renaming either could replay already-applied SQL. The preflight reports that collision as a warning, requires both filenames to remain, and rejects any new duplicate number. Never mark unknown remote history applied or renumber it without reconciliation.

Before writing a migration, take its number from the register: [migration-register.md](migration-register.md). It also says what breaks when a Worker is deployed before its migration, and which migrations cannot be undone.

### History preservation (#485, #486)

Applied history is immutable. The preflight compares the candidate tree with two independent bases and reports each kind of change as its own error:

| Finding | Meaning |
| --- | --- |
| `MIGRATION_EDITED` / `MIGRATION_DELETED` / `MIGRATION_RENAMED` | An earlier D1 file no longer has its recorded bytes, is gone, or has the same bytes under another name. |
| `MIGRATION_NUMBER_DUPLICATE` (error) | A new file reuses a numeric prefix. Only `0004_generation_jobs_objects.sql` and `0004_scene_stage.sql` may share one (still a warning), and both names must remain. |
| `MIGRATION_ORDER` | A new file is numbered before the newest earlier one. |
| `DO_HISTORY_ORDER` / `DO_HISTORY_TAG` / `DO_HISTORY_OPERATION` / `DO_HISTORY_REMOVED` | The `[[migrations]]` list for the target no longer starts with the whole earlier sequence: reordered, a tag moved to another operation, an operation changed under its tag, or an entry dropped. |
| `DO_HISTORY_ENVIRONMENT` | A named environment declares its own `migrations` list. All targets share the one top-level history. |
| `MIGRATION_PATH` (field `d1_databases`) | An environment other than the selected target names a different migration directory. |
| `MIGRATION_UNRECORDED` / `DO_HISTORY_UNRECORDED` | A new migration is not yet in the manifest. |
| `MIGRATION_MANIFEST_INCOMPLETE` | A file that exists unchanged at the base commit has no manifest entry: restore the entry, do not renumber the file. Without a base the same case is reported as `MIGRATION_ORDER`, whose text names both causes. |
| `MIGRATION_MANIFEST` / `MIGRATION_MANIFEST_REWRITTEN` | The manifest is missing or malformed / lost or changed an entry the base commit has. |
| `HISTORY_BASE` | `--history-base` named a commit Git could not read. The comparison is blocked, never skipped. |

**The two bases.**

1. `deployment/migration-history.json` is a committed manifest of every D1 filename with its SHA-256 and of the Durable Object sequence. Every preflight reads it, including the one inside `npm run deploy` and `npm run db:migrate:remote`, where no Git base is meaningful. After adding a migration run `npm run history:record`; it only appends, and refuses to write when an existing entry no longer matches.
2. `npm run preflight -- --history-base <commit>` reads the migration files, `wrangler.toml` and the manifest of that commit from Git objects (`git show <commit>:...`), not from the working tree. CI passes the pull request's base commit (`github.event.pull_request.base.sha`), or on a push to `main` the previous tip (`github.event.before`), after fetching exactly that commit. A pull request can therefore rewrite the manifest and the history together and still be reported, because neither edit changes what the base commit contains. A base that predates the manifest is still compared file by file.

**Every target, whatever `--target` is.** CI runs the preflight for `local` only, so the Durable Object sequence of every environment (in the candidate and in the base configuration) and the migration directory of every environment's D1 bindings are checked on each run, not only those of the selected target. The Git base reads the file `--config` names; `npm run history:record -- <config>` does the same.

`MIGRATION_ORDER` (a new file numbered below the newest earlier one) goes beyond what #485 asked for; it stays an error pending the issue owner's confirmation.

Limits: the comparison runs from the pull request's own copy of `scripts/deployment/` and `.github/workflows/ci.yml`, so a change that edits the check or its CI step needs the same review as a change to history. Neither base is the target's applied history: the online preflight compares that separately, [below](#what-the-target-has-applied-1320). The deployment test suite also runs a local Wrangler state witness for #486. It starts the shipped v1/v2 SQLite operations with disposable classes, writes two distinct records, stops the runtime and restarts the same local storage after adding a test-only migration. Both exact records survive and the new namespace starts empty. This verifies an append and restart in local emulation.

### What the target has applied (#1320)

With `--online`, once every other remote check has passed, the preflight reads the target database and compares it with this checkout. D1 keeps the **name** of each migration it applied, not its bytes, so the schema itself is compared too: it must be exactly what the applied files produce.

| Finding | Meaning |
| --- | --- |
| `APPLIED_PENDING` (warning) | Migrations are waiting. `npm run deploy` refuses until they are applied. |
| `APPLIED_UNKNOWN` | The database has a migration this checkout does not. Use the checkout that made it. |
| `APPLIED_ORDER` | A later migration is applied and an earlier one is not. |
| `APPLIED_TWICE` / `APPLIED_UNLISTED` | The list names a migration twice / there are tables and no list. |
| `APPLIED_SCHEMA` | The names fit and the schema does not: a file was edited after it was applied, or someone changed the schema by hand. |
| `APPLIED_READ` | The database could not be read. This blocks; it is never skipped. |

`npm run db:migrate:remote` then makes going back possible before it changes anything, and stops at the first step that fails:

1. It exports the database to `--backup-dir`: an existing folder outside the repository that only you can open. **The export holds private data.** Requests to the database wait while it runs.
2. It restores that export into a local copy, applies the pending migrations to the copy, checks the schema and references, and deletes the copy.
3. It takes a Time Travel bookmark and writes it beside the export, with the digests and the pending names.
4. It checks that nobody migrated the database meanwhile, applies the migrations, and reads the database again.

To undo it, read [Database backup and restoration](#database-backup-and-restoration) first: going back to the bookmark also undoes everything people did since.

For a fresh authorized environment, prepare its resources/intent/session key first. Apply the schema through the explicit-target entrypoint, then list pending migrations and inspect required tables before bootstrap. The initializer is still gated by target/resource preflight. Do not seed development users into preview/production.

```sh
npm run db:migrate:remote -- --target preview --intent deployment/preview.local.json --secrets-file deployment/preview.secrets.json --online --backup-dir /PRIVATE/BACKUP/FOLDER
npx wrangler d1 migrations list DB --remote --env preview --config wrangler.toml
npx wrangler d1 execute DB --remote --env preview --config wrangler.toml --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
```

**The release that adds `v3` cannot be rolled back past.** Deploy it with `WITHDRAWAL_RECORD = "off"` and turn recording on in a later release; see [withdrawal-record.md](withdrawal-record.md#turning-it-on). The same holds for `v5`, the storage of work sessions: apply `0100_work_sessions.sql` first, and fix problems afterwards with a new version. See [sessions.md](sessions.md#where-it-is-kept).

**Order: migrate, then deploy.** `npm run deploy` (`operate.ts deploy`) builds and uploads the Worker only; it never applies D1 migrations, and a deployment preflight test pins that. Run `npm run db:migrate:remote` for the same target first and confirm with `wrangler d1 migrations list` that nothing is pending. In particular, migration `0013_admin.sql` must be applied before a Worker that includes the super admin code (#126 to #128) is deployed: every sign-in writes the session columns it adds, so the new Worker against the old schema fails sign-in. See [super-admin.md](super-admin.md#release-and-rollback). Likewise `0021_review_comment_operations.sql` goes before a Worker with review comment retries (#138): against the old schema, a reviewer's comment sent with an `Idempotency-Key` fails with 500 (comments without the header still work). Rolling that Worker back needs no schema change; see [review-links.md](review-links.md#retrying-a-comment-whose-acknowledgement-was-lost-138). `0022_take_publications.sql` goes before a Worker with take Publish (#316): against the old schema only `/api/takes/:id/publication` fails (500), and nothing else reads the table. Rolling that Worker back needs no schema change; published bytes stay in R2 under `users/{userId}/publications/` and the rows in D1. To withdraw Publish but keep receipts readable, remove only the POST route; see [take-publication.md](take-publication.md#publish-route-316). `0025_export_dispatch.sql` goes before a Worker with export dispatch recovery (#469): against the old schema creating a handoff package fails with 500. Rolling that Worker back needs no schema change; see [handoff-packages.md](handoff-packages.md#dispatch-and-repair-469-470-471). `0026_export_take_source_cleanup.sql` goes before a Worker with take identity and upload cleanup for packages (#488, #489): against the old schema creating a handoff package fails with 500. Rolling that Worker back needs no schema change, but the previous Worker closes open upload-cleanup records without deleting their objects; see [handoff-packages.md](handoff-packages.md#take-identity-and-cancelled-uploads-488-489) before rolling back.

Remote initialization/migration is a write operation and was not run here. Existing resources with unexpected deployed bindings stop the guard; investigate the target rather than bypassing it. D1 schema migration is not a Durable Object migration. Preserve the existing `v1` GenerationJob, `v2` SceneGraph, `v3` WithdrawalLog, `v4` UserFeed and `v5` WorkSession SQLite histories; do not remove/reuse tags or treat a Worker rollback as a DO data reset.

## Database backup and restoration

Use a protected backup directory, access-limited token and the exact account/environment. D1 SQL exports contain private user/project/session data. Keep them encrypted and outside Git/CI artifacts. `npm run db:migrate:remote` takes a bookmark and an export by itself ([above](#what-the-target-has-applied-1320)). By hand:

```sh
npx wrangler d1 time-travel info DB --env production --config wrangler.toml --json
npx wrangler d1 export DB --remote --env production --config wrangler.toml --output deployment/backup.production.sql
```

For a restore drill, first import into an owner-authorized **separate empty restore database**, with its own config/intent. `d1 execute --file` does not safely merge an export into a populated database. Check row counts, foreign-key integrity, migration full names and known project/scene/asset references. Test authenticated read/edit/export in the isolated restored application. This repository's smoke proves a fresh **local** export/restore witness, not a live full disaster-recovery exercise.

Production Time Travel restoration is a destructive owner operation. Pause/reconcile processing and capture a current bookmark before any restore. Select an actual retained bookmark, verify the plan's retention/target, then use the explicit environment:

```sh
npx wrangler d1 time-travel restore DB --bookmark OWNER_REVIEWED_BOOKMARK --env production --config wrangler.toml
```

Time Travel commands act remotely; do not append a misleading `--local`. D1 restoration does not restore R2, SceneGraph/GenerationJob storage or provider-side tasks. Quiesce/reconcile those systems and recover a consistent application snapshot. Do not rewind paid running/unknown jobs into queued jobs or automatically replay an external task. Reconcile sessions/review grants and revoke stale access where appropriate. Record the restore result and rerun acceptance before resuming traffic.

## R2 assets and coordinated recovery

Keep asset buckets private. Owner/user prefixes, object metadata, content types, hashes and D1 references are part of recovery, not just object bytes. Scope R2 S3 credentials to the required bucket/operations and use a protected AWS profile; an R2 S3 key is not the Cloudflare API token. The S3 endpoint is the selected account's `https://ACCOUNT_ID.r2.cloudflarestorage.com` (with the chosen jurisdiction endpoint where applicable).

Use read-only `aws s3api list-objects-v2` with pagination, `head-object` for each key and `get-object` into a protected backup. Preserve a private manifest containing exact key, byte length, content type/cache headers, custom metadata/provenance and a computed SHA-256. ETag is not a universal content hash. An `aws s3 cp --recursive` download alone loses metadata; do not call that a complete restore backup. Do not use destructive sync/purge for recovery.

Restore **into a separate authorized bucket first**, preserving metadata and keys; validate bytes/hashes, private access and every referenced asset against the matching D1/scene snapshot. Never promote generated visual-only provenance during restore. Do not assume bucket versioning/retention is enabled. Generation/scene DO state needs its own coordinated recovery plan or owner-authenticated scene exports; D1 plus R2 alone is not certified full application recovery. No R2 production objects were read or written for this work.

## Queue failures and DLQ recovery

The configured source has batch size 5, timeout 5 seconds and 3 retries; the DLQ is separate. Verify the actual consumer points to the selected Worker and DLQ and both queues have compatible jurisdiction. Queue metadata does not prove task completion. Inspect application job rows/provider records before changing delivery:

```sh
npx wrangler queues info OWNER_REVIEWED_QUEUE --env production --config wrangler.toml
npx wrangler queues pause-delivery OWNER_REVIEWED_QUEUE --env production --config wrangler.toml
# Owner diagnoses/reconciles each affected job/provider outcome here.
npx wrangler queues resume-delivery OWNER_REVIEWED_QUEUE --env production --config wrangler.toml
```

**What a dead letter is here (#1325).** The Worker also reads the dead-letter queue. A message gets there when even its failure could not be written, usually because the database was down. The Worker records the message's id and job or package id in `dead_letters`, and does nothing else: a queued job's Durable Object sends it again every minute for about four hours, not counting time without a database, and the hourly sweep repairs exports. The operations console counts dead letters of the last 24 hours and marks the queue section degraded. While the database stays away it tries up to 100 times, at most an hour apart, which is almost three days; after that Cloudflare drops the message. The queue's name must end in `-dlq`, which is how the Worker knows it.

**Before going back to a Worker without this reader,** remove its consumer, or that Worker will treat the dead letters as new work: `npx wrangler queues consumer remove DEAD_LETTER_QUEUE WORKER_NAME`.

Pause/resume are owner write operations, not audit commands. They do not cancel accepted provider tasks. DLQ messages expire; use the current account retention policy and alerts rather than treating a DLQ as a backup. Inspect messages through an owner-authorized dashboard/pull consumer without publishing prompts, signed URLs or assets. Do not bulk replay or purge. Cancelled, deleted, stale, completed and unknown-paid-outcome jobs must not be re-submitted. After the relevant security changes are integrated, use the application's owner-scoped retry path for a reconciled failed job; queue at-least-once delivery still does not establish provider exactly-once billing. Record the cause, outcome and intentional retry separately.

## SAM 3D GPU deployment

Follow the existing [GPU runbook](../gpu/sam3d/README.md), [source/licence record](../gpu/sam3d/SOURCES.md), [performance protocol](../gpu/sam3d/PERFORMANCE.md) and [lock requirements](../gpu/sam3d/locks/README.md). They remain authoritative. A static container check/CPU fixture is not CUDA compilation or inference.

The owner must obtain both gated checkpoint permissions, use an authorized Linux/CUDA build, review the full GPU dependency lock and image digest, prepare pinned offline model artifacts and record actual reconstruction quality/VRAM/latency/utilization. Select/authorize hosting, credential storage, idle/timeout/concurrency budgets and a measured product quote before changing the register. Set `SAM3D_ENDPOINT` as a public non-secret RunPod endpoint in the chosen environment, `PUBLIC_ORIGIN` to its verified app origin, and `SAM3D_API_KEY` through secret storage. Confirm active-job signed read/upload, revocation, replay and cancellation on the deployed candidate using owner-approved fixtures. The preflight never accepts model gates, provisions a GPU or infers price from CPU tests.

## Rollback

The step-by-step check and the table of what can be undone: [deployed-release-acceptance.md](deployed-release-acceptance.md).

Record the previous known-good version before any change. Confirm code compatibility with current D1/DO schema, queued jobs and static assets. Rollback restores Worker code/routing, not connected data. Do not combine code rollback with an unreviewed database rewind. Use the exact selected target and reviewed version:

```sh
npx wrangler deployments list --env production --config wrangler.toml
npx wrangler rollback OWNER_REVIEWED_VERSION --env production --config wrangler.toml
```

These are owner operations. Verify the target, preserve the incident/change record and repeat smoke/queue/data acceptance. If an old version cannot understand current schema or assets, use a reviewed forward fix. GPU worker rollback is separate: pin the previous reviewed image digest/model manifest/contract and reconcile any in-flight RunPod task before re-enabling it. Neither the preflight nor CI performs rollback.

## Rotating SESSION_SECRET

Every secret, how to change it and what to do if it leaks: [outside-parties.md](outside-parties.md#secrets).

`SESSION_SECRET` signs two kinds of short-lived token: the 12-hour grant a reviewer gets after unlocking a password-protected review link, and the 2-hour file addresses given to a GPU host for one job. Sign-ins are not affected; they are database sessions. Review links themselves are stored as hashes and keep working when this secret changes.

The Worker signs new tokens with `SESSION_SECRET` only. When `SESSION_SECRET_PREVIOUS` is also set, it still accepts tokens signed with that older value.

Before you start, you need the old value in hand. Cloudflare cannot show a stored secret: neither `wrangler` nor the dashboard reads one back. Step 1 therefore takes the old value from your own secret store. If you do not have it there, a rotation that breaks nothing is not possible; do not start at step 2 expecting a window. Use the leak path at the end of this section instead, and expect its cost: reviewers of password-protected links enter the password again, and GPU jobs in flight are retried.

To rotate without breaking tokens that are already out:

1. Set `SESSION_SECRET_PREVIOUS` to the value currently in `SESSION_SECRET`, copied from your own secret store.
2. Set `SESSION_SECRET` to a new random value (at least 32 random bytes, for example `openssl rand -hex 32`). From now on everything new is signed with it.
3. Wait at least 12 hours, the longest life of any token signed with the old value.
4. Delete `SESSION_SECRET_PREVIOUS`. Tokens signed with the old value are refused from this point.

```sh
npx wrangler secret put SESSION_SECRET_PREVIOUS --env production --config wrangler.toml
npx wrangler secret put SESSION_SECRET --env production --config wrangler.toml
# at least 12 hours later
npx wrangler secret delete SESSION_SECRET_PREVIOUS --env production --config wrangler.toml
```

These are owner operations. Enter values at the prompt, never as shell arguments, and keep them out of `wrangler.toml`, tickets and chat. Do steps 1 and 2 in that order: between them both names hold the same value, which is harmless. Rehearse on preview first.

If the old value has leaked, or you do not hold a copy of it, skip the window: set the new `SESSION_SECRET` and make sure `SESSION_SECRET_PREVIOUS` is not set. Reviewers of password-protected links enter the password again, and a GPU job in flight fails its file transfer and must be retried.

## Owner readiness checklist

> **Historical notice (22 December 2026, #440).** The rows for SAM 3D on an endpoint,
> Tripo, World Labs, Workers AI and Zoo are superseded. Decision D1 in the register of
> #439 rules out hosted model, CAD and generation services. Do not configure keys or a
> binding for them. The core hosting row still applies.

| Capability | Owner evidence still required |
| --- | --- |
| Core hosting | Account/resource ownership and regions; isolated preview/prod IDs/names/namespaces; private assets; reviewed origin/routing/access policy and any DNS authorization; secret rotation; full migration history; restore drill; monitored Queue/DLQ/DO behavior; exact deployment commit/version. |
| SAM 3D #31 | Both checkpoint permissions; reviewed source/model terms; authorized CUDA build/full lock/image digest; real quality/memory/latency measurements; GPU host/access/budget approval; endpoint/key/origin; measured approved quote and register clearance. |
| Tripo segmentation #32 | Existing owner-confirmed provider register does not create a product-price row. Approve the separately documented product quote, configure credentials and verify actual provider output/hierarchy/material/provenance on an authorized preview. Do not substitute provider credits for product credits or enable Hunyuan. |
| World Labs #12 | Choose the retirement/migration path using the current primary notice; preserve/download owner-accessible retained assets where authorized; configure actual API key; reconcile product quote/register, origin and actual alignment/output acceptance. Atlas is not assumed to be an API-compatible replacement. No new generation is initiated by preflight. |
| Workers AI #6 | Owner-authorized current model id/schema/licence/product terms/quote; binding/account access; separately authorized real inference/image-quality/context/failure/latency evidence. The configured legacy text id's availability is unresolved; listing a model does not prove inference access. Vision remains gated. Review optional Gateway logging/cache/data policy and costs. |
| Zoo text-to-CAD #41 | Appropriate customer-facing product/data permissions, actual rate/quote, credentials, supported creation/execution/export contract and a reviewed sandbox/runtime architecture. There is no Worker Zoo adapter/KCL runtime to enable by setting a key. Existing strict local parametric/STEP validation does not satisfy general text-to-CAD. |

No checklist completion, permission, price, model availability or paid acceptance is inferred by the tooling.

## Validation and primary references

Run `npm run test:deployment`, `npm run check`, `npm test`, `npm run build`, three `wrangler deploy --dry-run` targets, and `node --import tsx scripts/deployment/ci-smoke.ts`. Packaging success means code/config bundle validation, not remote resource readiness. Real account metadata above was read only; deterministic API fixtures exercise success, wrong targets, permissions, malformed responses, pagination, missing bindings, scoped bootstrap and redaction without a Cloudflare token.

Primary references checked alongside installed help/schema: [environments/inheritance](https://developers.cloudflare.com/workers/wrangler/environments/), [configuration/automatic provisioning](https://developers.cloudflare.com/workers/wrangler/configuration/), [secrets](https://developers.cloudflare.com/workers/configuration/secrets/), [D1 commands](https://developers.cloudflare.com/d1/wrangler-commands/), [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/), [DLQ](https://developers.cloudflare.com/queues/configuration/dead-letter-queues/), [R2 S3/AWS CLI](https://developers.cloudflare.com/r2/examples/aws/aws-cli/), [Worker rollback limits](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/). Recheck plan/retention/CLI details before an actual owner operation; this document does not authorize one.

Initial local evidence for this implementation: 63 deployment/local-isolation contracts, 638 Worker tests, 152 client tests, all four TypeScript targets and 3 security checks passed; dependency audit reported zero vulnerabilities. Default/preview/production packaging dry-runs passed without uploading. The disposable local D1 export/restore retained `roundtrip-known` exactly, and the compiled Worker served the restored state with the expected health environment, anonymous API denial and SPA. These results do not establish a remote deployment or provider acceptance. Exact PR-head CI and browser evidence are recorded in the linked issues/PR.

Final verification after incorporating S07's main `07e1924`: 70 deployment contracts, 640 Worker tests, 160 client tests, four TypeScript targets, three security checks and seven focused Chromium cases passed. All three packaging targets and the disposable local restore/runtime smoke passed again. Routing, stale secret-name evidence, empty bootstrap secret uploads and legacy ambient credential regressions were first reproduced as failing checks and then corrected. The tests use authored policy fixtures so an owner can later confirm real provider entries, add prices or populate resource IDs without a test requiring those items to remain missing.
