# Checking a deployed release, and going back (#354, #544)

**Status: prepared, not run.** Every step that deploys, writes or rolls back needs the
owner's approval and a named person. Run it on an isolated preview first, then on
production. General rules are in [deployment.md](deployment.md). For the first production
release, start with [first-release-evidence.md](first-release-evidence.md).

The site is two deployments: Pages serves the front end and passes `/api` to the Worker.
They go out one after the other, so **for a few minutes the old front end talks to the new
API**. A release that cannot do that must be split into two.

## 1. Before

Write these down. Without all of them, do not deploy.

- [ ] The commit, with its CI passed, and a clean checkout of it.
- [ ] The Worker version and the Pages deployment that serve now, and their
      `/release.json` and `/api/release`.
- [ ] A D1 bookmark with its time, and jobs in progress.
- [ ] The candidate's `dist/public/build.json` and `dist/public/release.json`, and
      `dist/api-release.json`, which the reviewed deploy command writes. Keep these exact
      files; never build again to get them.
- [ ] D1 migrations the target has, compared with the candidate's. New ones run in number
      order and before the Worker.
- [ ] **Whether the candidate adds a Durable Object migration.** If it does, there is no
      going back to an earlier version. Release it alone, and expect to fix forward.
- [ ] Which going-back row in section 5 applies.

Locally, the same pair must pass first:

```sh
npm run build
SCENOGRAPHIST_SMOKE_PAIRED=1 node --import tsx scripts/deployment/ci-smoke.ts
```

## 2. Deploy

1. D1 migrations. If one fails, stop: the earlier ones stay applied. Fix that file's cause
   and run the same command again; it continues with the pending ones.
2. The Worker. Check `/api/release` and `/api/health`, with the old front end still serving.
3. Pages, from the artifact in section 1.

## 3. Read back, no writes

```sh
npm run smoke:deployment -- https://HOST ENVIRONMENT --build dist/public/build.json --api-release /private/candidate/api-release.json
```

It must end with `paired smoke passed`. It refuses with:

| Code | Meaning | Do |
| --- | --- | --- |
| `SMOKE_RELEASE_PAIR` | Front end and API do not belong together, or one does not say what it is | Wait a minute for the rollout, run once more, then go back |
| `SMOKE_STALE_BUNDLE`, `SMOKE_BUILD_ID` | Other bytes than you built | Do not purge caches and hope. Find out what is being served |
| `SMOKE_PAGE_HEADERS` | The front end host does not send the security headers | Check that `_headers` was deployed with the front end. After going back, see section 5 |
| `SMOKE_ANONYMOUS_API` | Someone signed out can read projects | Go back at once and treat it as an incident |
| `SMOKE_HYDRATION_UNAVAILABLE` | No browser on your machine | Install one. A run without it does not count |

Then ask for `/api/nothing-here`: it must answer JSON, not the page.

## 4. Use it, with a disposable account

Writes to the target, so it needs separate approval.

| Check | Passes when |
| --- | --- |
| Files with no project | It says there is nothing yet. No made-up storage or sync figures |
| Upload a small synthetic file, download it, reload | Same SHA-256 both times, still listed |
| Open that file's address signed in as a second account, and signed out | 404 and 401 |
| A second project of the same account | Does not list the file |
| **Old tab:** opened before the release, with an unsaved change. Save, then open Studio and Review | The change is saved once. A missing part of the page asks for a reload and keeps the draft |
| Open a scene and a take made before the release | Same content |
| Delete the file, the project and the account's sessions | The file's address answers 404 |

Record: date, person, host, both release records, each result, and what was not run.
No addresses, cookies or ids of real people.

## 5. Going back

Decide within the time agreed in section 1. Code goes back; **data does not**.

| The release contained | Going back |
| --- | --- |
| Front end only | Pages: return to the previous deployment |
| Worker only, no migration | `wrangler rollback` to the version in section 1 |
| Both | Front end first, then the Worker, so the new front end never meets the old API |
| D1 migrations that only add | The same. The old code ignores the new columns. Leave the migrations applied |
| A D1 migration the old code cannot work with | Fix forward. Do not rewind the database to undo code |
| **A Durable Object migration** | **Not possible.** Cloudflare refuses. Turn the feature off with its setting, and fix forward |

Afterwards:

1. Run section 3 with the **previous** pair's records. A mix must be refused.
   Going back to a front end from before #1266: it sends no security headers, so this
   checkout's smoke stops with `SMOKE_PAGE_HEADERS`. Run the smoke from the previous release's
   own checkout instead, and record that the headers are missing until you go forward again.
   Going back to a front end from before 21 December 2026: shots saved with continuity fields
   (marks, time range, focus, framing notes) do not show, and adding a shot there replaces the
   saved ones. Tell people not to edit scenes that have shots until you go forward again (#563).
2. Open the scene and the draft from section 4.
3. Check queued jobs before anything resumes. Nothing paid may start twice.
4. Access withdrawn during the release stays withdrawn: a revoked link and a signed-out
   session still fail.

If data was damaged, this is a restore, not a rollback:
[staging-restore-handoff.md](staging-restore-handoff.md).

## What is proved locally, and what is not

Locally (25 December 2026, integrated tree `814c39d7`, synthetic data): the genuine pair
passed with a real browser,
through local Pages ([#1007](https://github.com/Scenographist/scenographist/pull/1007); without it, this check skips Pages). Four altered pairs were refused: a wrong entry digest, changed
entry bytes, a front end for another API contract, and a front end record of another build. A
build from a checkout with an uncommitted file was refused as well.

Not proved: any real host, the change of traffic between versions, caches in between, and
going back on Cloudflare. #354 and #544 stay open until sections 3 to 5 have a dated record.
