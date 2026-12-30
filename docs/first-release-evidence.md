# First production release: evidence and checks (#1348)

**Status: prepared. Nothing here has been deployed.** The deploy is the owner's decision
(A4 in #439). How to deploy, read back and go back is in
[deployed-release-acceptance.md](deployed-release-acceptance.md), and the exact commands for release 1
are in [first-release-runbook.md](first-release-runbook.md); this page says what to
release, what is already proved, and what to record for each waiting issue.

## Which commit

On 23 December production served the 8 December front end, byte for byte a build of
`dcd087ef` ([record on #156](https://github.com/Scenographist/scenographist/issues/156)). Its
Worker is from before 9 December. That was not read again for this page.

`main` contains Durable Object migration `v3` since #911. Once it is deployed, Cloudflare
cannot go back to an earlier version. [withdrawal-record-rollout.md](withdrawal-record-rollout.md)
therefore asks for a release that has run well for a day before it, and for little else in it.

| | Release 1: `a182cc46` | Release 2: `main` |
| --- | --- | --- |
| Fixes for the eight issues below | All | All |
| Going back to 8 December | Possible | **Not possible**, nor to release 1. Fix forward |
| CI on that exact commit | Every check passed, 25 December | Read it on the commit you choose |
| D1 migrations to apply | 0013 to 0037 | 0041 and later |
| Security headers (#1266), deep readiness check, applied-migration check (#1320) | Not in it | In it |

**Recommended: two releases,** `a182cc46541ea7843041fdb375f8bb75e189850f` first. It is the
newest commit without `v3` on which every check passed. One release of `main` is quicker, but the
first deploy in weeks would then have no way back.

## Evidence

"Local" is a test on synthetic data. "On the host" must be recorded for each release.

| Area | Local | On the host |
| --- | --- | --- |
| Front end identity | `build.json`, `release.json`: `release-probe.test.ts`, `smoke.test.ts` | Paired smoke passes against the kept build files |
| Worker identity | `/api/release`: same tests | The same smoke. The commit equals the one released |
| Database version | From production's 13 files (`0001` to `0012`, `0004` twice) to `0037`, with rows, by Wrangler: see the runbook. Upgrade from every earlier version with a row in every table: `migration-upgrade.test.ts`, release 2 only. The 8 December Worker on today's tables: see below | Names in `d1_migrations` before and after; `/api/health` does not say `behind` |
| D1, R2 and Queue readiness | `readiness.test.ts`. Release 2 only | `/api/ready` answers 200 with the secret set. In release 1: upload, download and one free export of a disposable account |
| Old browser tabs | The 8 December front end on the new Worker: see below. A missing part of the page: `release-missing-chunk.spec.ts` | "Old tab" row in section 4 of the acceptance page |
| Pending drafts | `brief-draft-recovery.spec.ts`, `brief-draft-lifecycle.test.ts` | Type a draft before the release; it is there afterwards |
| Scene revisions and Durable Objects | `durable-object-upgrade.test.ts`, `studio-conflict-recovery.spec.ts` | A scene from before the release opens at the same revision, and one edit adds one |
| Billing | `/api/capabilities`; [billing checklist](billing-live-configuration-checklist.md) | `billing.checkout` says what the owner chose. No payment is made to test a release |
| Security headers | `page-headers.spec.ts`. Release 2 only | The smoke's `SMOKE_PAGE_HEADERS` |
| Connectors | `/api/capabilities`, [capabilities.md](capabilities.md) | Every connector without settings says so. None is switched on by the release |
| Going back | `receipt.test.ts` covers the record. The two tests below cover old code on new data | Rehearsed on staging **before** production: [section 5](deployed-release-acceptance.md#5-going-back) |

### Old code on new data, 26 December 2026

- **8 December Worker, today's tables.** All its own Worker tests ran against the 40
  migrations of `main` at `fc301ba1`. All passed (the first run lacked one
  package and had one timeout, both repeated with its own 13 files; the rerun passed).
- **What the schema comparison reports** between the two: three references from `admin_grants`
  to `users`, which matter only if the old Worker deleted a user. It never does. Two checks on
  `generation_jobs` only allow more.
- **8 December front end, new Worker.** That build's own browser tests for Studio, review
  expiry, connections, units and the film, IFC and MVR exports ran in Chromium against each
  Worker, once with `a182cc46` and once with `main`: 17 of 17 passed on both, with 2 skipped as on
  its own Worker. On `main` one expected sentence had to be changed, because the refusal of an
  object outside the footprint is worded differently.

Not proved: queued jobs, live connections and caches while traffic changes over, and rows that
the new Worker wrote and the old one then reads, beyond what these tests create.

### Production's database, 27 December 2026

Session 39 read the list of applied migrations at 19:50 UTC with one `SELECT`, through the owner's
Cloudflare connection: 13 files, `0001` to `0012`, where `0004` occurs twice. So 23 are pending for
release 1. Nobody has checked this reading a second time; step 2 of the runbook does.

## The eight waiting issues

Run these on the served release with a disposable account. **Use the scripts of the released
commit.** Nothing here needs a paid request. Record: date, release id, viewport, result.

| Issue | Do | Passes when |
| --- | --- | --- |
| #353 | With no projects, start from the dashboard, Projects and Studio. Then, in a Stage project, create an empty scene with Game chosen, 12 × 8 × 4 m. Reload | Each start lets you name a project. Cancel leaves none, a double click makes one. The scene JSON says Game |
| #355 | Compare the sidebar, More and Settings. Compare Files and Settings. Sign in as a second account | Same person everywhere, never "Guest User". Same storage figures. Nothing of the first account |
| #358 | `node --import tsx scripts/deployment/draw-voice-accessibility.mjs https://HOST BUILD_ID` | It passes. Screen readers are a separate row under #147 |
| #151 | Open `/draw` at 390 and 320 px. Draw by touch, undo, redo, rotate | The board fits, the stroke lands under the finger and survives rotation. A real phone and pen are rows P3 to P6 in [the operator packet](devices/operator-packet.md) |
| #836 | Dashboard and New scene: 11 words, then 12. Sizes -2, 0, `abc`, blank | 11 words cannot start a breakdown, by keyboard either; 12 can, but do not send it. No wrong size creates a scene, and each says why |
| #837 | Tab through the project list and the composer at 1440 and 390 px. Read the accessibility tree | Every button has a name; grid, list and output say which is chosen |
| #841 | A scene with four boxes and no paid jobs. Compare its card, the cost table and Studio | Four objects in all three. Generated objects 0. "0 credits · no jobs", not a dash |
| #550 | Signed out, open `/guides` and three chapters, on a phone size too. Signed in, open Help. Cause one refused export and preview the support summary | Pages open without signing in. The summary has build, time, step, code and reference, no brief text, and copies only when asked |

#550 also asks for a test with a learner, and #151 and #358 for real devices. A passing release
check does not finish those parts.

## Still needed from the owner

1. A go-ahead to create staging. On 27 December the owner asked to plan `a182cc46` first, and to prepare staging first.
   That is not permission to deploy.
2. The Cloudflare account and a staging copy (#1350, #1317).
3. A named person for the deploy, the going-back rehearsal and the checks above.
