# CI qualification · 21 December 2026

Inspected main at `b0e4b44840a9d7805c7d242fe53fa99ffddad7dd`. The earlier [A1 baseline](session-handoffs/2026-12-14/A1.md) retains its separate run population and matched local build-reuse trial.

## Main branch rules · #457

GitHub reported `main` as unprotected and returned no active branch rules or repository rulesets. The expected contexts are **ci-gate**, **design-coverage**, and **experience-geometry**. Each came from the GitHub Actions app (`github-actions`, app ID `15368`) on a real pull request. [Passing full-route PR #522](https://github.com/Scenographist/scenographist/pull/522/checks)

The current gate and proposed context requirements produced these offline rehearsal results:

| Rehearsal | Expected and observed |
| --- | --- |
| Full route, all required results successful | Allow |
| Prose route, only intentionally routed jobs skipped | Allow |
| Specialist failure inside the gate, or a failed standalone geometry context | Block |
| Interrupted run with a cancelled browser shard | Block |

To activate the rule after the full and prose trials, the repository owner can use **Settings → Code, planning, and automation → Rulesets → Rulesets → New branch ruleset**. Name it `Protect main`, target **Default branch** (currently `main`), select **Require a pull request before merging** and **Require status checks to pass before merging**. Add the three exact check names above and select **GitHub Actions** as each check's expected source. Use the repository's chosen review policy, leave the bypass list empty for this trial, and set enforcement to **Active** only when the three contexts have posted recently and the owner is ready to enforce them. [Creating rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository), [Available rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)

Keep Draw input, Experience Studio and Review walkthrough advisory. GitHub can leave a path-filtered required workflow pending. Keep merge queue disabled until every required workflow handles `merge_group`. For rollback, disable the new ruleset and confirm the active rule list again. CODEX-11 used only read-only settings calls. This ruleset has not been activated or exercised against an actual merge. [Required-check troubleshooting](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)

**Owner check on 2026-12-22.** In the signed-in settings pages, the owner's browser session found no rulesets and no classic branch protection. The check selector offered all three exact names with GitHub Actions as the source. A ruleset named `main-required-checks` was filled in but **not created**. It has these settings:

- Active, with an empty bypass list, on the default branch;
- a pull request required, with 0 approvals;
- the three checks above, with "up to date" off;
- force pushes blocked and deletions restricted;
- no merge queue and no path-filtered checks.

**Superseded the same day.** The GitHub API shows an active repository ruleset, `Protect main` (ID 30242559), created at 2026-12-22T17:45:15Z. Read at 21:02 UTC, its rules for `main` are:

- the three checks above required, each from GitHub Actions (app 15368);
- a pull request required, with 0 approvals;
- force pushes blocked, deletions restricted and an empty bypass list;
- "up to date" **on**, where the prepared settings had it off. After each merge, every other open pull request must take in `main` and pass the checks again;
- `require_extra_approval_for_unattributed_changes` on, which was not in the prepared settings. Its effect on merges here has not been tested.

**Changed on 2026-12-23.** The owner turned "up to date" off. The ruleset was last updated at 08:54 UTC and, read again later that day, no longer requires it. The other rules listed above were the same; the bypass list was not read again. Pull requests can now merge without first taking in `main`, so two that pass separately can still break `main` together. Check `main` after merging pull requests that touch the same code.

**Protected merges, read on 2026-12-23.** All 59 pull requests found merged into `main` since the ruleset was created had the three checks green, from app 15368, before the merge. Four of them (#805, #820, #825, #853) changed only documentation, so that case now has real merges.

Still open: a refusal by GitHub itself. `ci-gate` has reported failure for failed and for cancelled runs, and none of the 39 heads with a failed or cancelled required check was merged, but no record shows GitHub refusing the merge. That needs `mergeable_state` read from a pull request that is not a draft and whose `ci-gate` has finished as failed, and from one whose run was cancelled, or the owner's rule-suite log.

## Specialist contribution · #465

For each lane, take its newest 25 terminal `pull_request` attempts available at 01:19 UTC. Pair to terminal primary CI by head repository, branch, SHA and nearest dispatch within five minutes. Use the earliest failed step's completion time for a failed attempt. Compare specialist browser failures with the full browser execution step when both exist. Retain cancellations in the population and exclude post-cancellation diagnostics from failure lead time. Checkout durations include only completed successful checkout steps. P95 uses nearest rank.

| Workflow | Successful / cancelled / failed | Checkout median / p95 | Paired primary runs | Time to first failure |
| --- | ---: | --- | ---: | --- |
| Design acceptance | 25 / 0 / 0 | 2 / 4 s (25) | 19 | None observed |
| Experience geometry | 23 / 2 / 0 | 2 / 3 s (23) | 19 | None observed |
| Draw input | 18 / 6 / 1 | 2 / 3 s (24) | 5 | 97 s, Chromium installation |
| Experience Studio | 16 / 9 / 0 | 2 / 3 s (23) | 16 | None observed |
| Review walkthrough | 15 / 10 / 0 | 2 / 3 s (23) | 13 | None observed |

The Draw installer failure appeared 80 seconds before the first failed recorded step of its paired primary run, which was interrupted. There was no paired full-browser failure to compare. This sample therefore establishes zero earlier comparable **test** failures. The geometry sample has no slow successful checkout to justify changing its job limit. Experience Studio and Review needed older attempts to reach 25. There were 22 and 19 respectively after 15 December 05:00 UTC, so those rows partly overlap the previous evidence window. [Draw attempt](https://github.com/Scenographist/scenographist/actions/runs/50703473745), [Paired CI attempt](https://github.com/Scenographist/scenographist/actions/runs/50703473665)

Draw and Review selectors already run before dependency installation. Experience Studio's selector uses Playwright discovery from the installed lockfile. A temporary unrelated spec was discovered by the primary command and assigned to exactly one shard. The two plans covered all 371 cases in 109 files with no missing, extra, duplicated or settings-changed cases. Removing the probe restores the original test tree.

## Runner and shard timing · #468

The latest 24 distinct terminal primary PR heads were created between 20 December 23:51 UTC and 21 December 00:59 UTC. Fifteen attempts were cancelled and nine failed. None had a successful full gate. Failed gate completion took 458 s median and 1,971 s p95 over 21 observed failed gate jobs, including cancellations long enough for the gate to run. These numbers describe failed work and cannot qualify a scheduling improvement. The clean-main run at the audited SHA was already failing on the unrelated DLQ cron assertion and missing Khronos report. [Main baseline](https://github.com/Scenographist/scenographist/actions/runs/50675808327)

| Quantity | Shard 1 median / p95 | Shard 2 median / p95 |
| --- | ---: | ---: |
| Job creation to runner start, successful shard jobs | 115 / 158 s (8) | 109 / 157 s (8) |
| Successful npm install steps | 12.5 / 16 s (14) | 13 / 16 s (14) |
| Successful browser steps | 1,210.5 / 1,342 s (8) | 1,482 / 1,505 s (8) |

Across the eight successful shard pairs, the median/p95 start gap was 33/125 s and their summed occupied job time was 2,795/2,949 s. The job API exposes creation and start, with no separate ready timestamp. Those durations include scheduling and job dependencies.

One matching head illustrates the browser boundary more closely. Both jobs were created at 00:49:43 UTC and restored the npm cache. Browser step start to first result was 25.5 s and 27.7 s. Subtracting the reporter's first test duration gives approximate first test starts 24.4 s and 25.9 s into the step. The client build and server startup are still grouped within the step. The earlier same-commit local comparison reported 45.1 s for cold, 40.4 s with npm cache and 31.7 s with a reused build. That dated local result excluded hosted transfer and runner contention. [Shard 1](https://github.com/Scenographist/scenographist/actions/runs/50703333524/job/156457300508), [Shard 2](https://github.com/Scenographist/scenographist/actions/runs/50703333524/job/156457300433), [Matched local trial](https://github.com/Scenographist/scenographist/issues/468#issuecomment-7717412376)

The existing registration pacing suite passed all 11 tests, including distinct local-server ledgers and a shared lock for workers hitting the same server. The two 35-minute jobs, worker counts and scheduling are unchanged. A hosted cold/cache/shared-build comparison and live trial of earlier starts, followed separately by any third-shard trial, remain open. Judge each on green comparable heads, both gate percentiles, unchanged skips and occupied runner time.

## Existing controls requalified

- **#461:** Review Worker suite 37/37. The 60-mesh run reported seed 70 ms, request 417 ms and assertion 0 ms for 183/183 responses. The separate test injected a 429 at reviewer 2's asset 40 and required a positional contract error.
- **#467:** Local audit and artifact regressions distinguished a synthetic registry outage from a finding and refused a synthetic marker. The latest 100 hosted dependency-review attempts had 97 successes, three cancellations and no failures. A fresh loopback run of the pinned action accepted the clean addition (exit 0) and flagged a synthetic vulnerable addition (exit 1). A hosted negative control stays unobserved. [A1 rehearsal](session-handoffs/2026-12-14/A1.md), [Hosted dependency check](https://github.com/Scenographist/scenographist/actions/runs/49171693111/job/151263752440)
- **#484:** The real workflow shard check passed. Removing one slot and changing only the denominator to three both failed their separate controls.
- **#486:** The current, append, reverse and swapped-tag history controls are already in the merge base. A separate deployment regression promotes the A1 disposable SQLite witness into the existing deployment suite.

## Timing sample references

Primary run IDs, in sample order. Resolve each with `gh api repos/Scenographist/scenographist/actions/runs/<id>`. Read the saved attempt with `gh api repos/Scenographist/scenographist/actions/runs/<id>/attempts/<attempt>/jobs`.

```text
50704424052 50704109595 50703980252 50703777279 50703776468 50703473665
50703474844 50703333524 50701914399 50701861446 50701734289 50701387147
50701387779 50701022192 50700785716 50700748932 50700581423 50700098587
50698732853 50698626505 50698626231 50698398326 50697273614 50697072025
```

Specialist attempts are recorded below as `run/attempt`.

**design-acceptance**

```text
50705343358/1 50705341130/1 50704952297/1 50704919508/1 50704424013/1
50704394233/1 50704109586/1 50703980334/1 50703777238/1 50703776381/1
50703473660/1 50703474743/1 50703333482/1 50703333471/1 50701914491/1
50701861351/1 50701734316/1 50701387771/1 50701386744/1 50701022213/1
50700785735/1 50700748950/1 50700581141/1 50700098780/1 50698732876/1
```

**experience-geometry**

```text
50705343611/1 50705341039/1 50704952307/1 50704919470/1 50704424060/1
50704394149/1 50704109623/1 50703980378/1 50703777227/1 50703776427/1
50703473663/1 50703474732/1 50703333509/1 50703333508/1 50701914344/1
50701861303/1 50701734279/1 50701387659/1 50701386835/1 50701022293/1
50700785629/1 50700748930/1 50700581181/1 50700098589/1 50698732815/1
```

**draw-input**

```text
50704952323/1 50704394323/1 50704109538/1 50703980315/1 50703777388/1
50703473745/1 50688648716/1 50550803415/1 50550615906/1 50550205342/1
50549553941/1 50548897456/1 50548174622/1 50547491079/1 50547203872/1
50535472373/1 50524632476/1 50514389567/1 50514384200/1 50514381986/1
50496551607/1 50496407778/1 50496085604/1 50493819724/1 50493818132/1
```

**experience-studio**

```text
50704919542/1 50704424089/1 50703776442/1 50703474738/1 50701861406/1
50701734301/1 50701386772/1 50701022231/1 50700581157/1 50698732869/1
50698398052/1 50690427740/1 50690327414/1 50689689525/1 50688648768/1
50687592932/1 50686729406/1 50535472391/1 50514389535/1 50514384116/1
50493819789/1 49546696543/1 49437178851/1 49432472352/1 49430218424/1
```

**review-walkthrough**

```text
50704919544/1 50704424028/1 50703776358/1 50703474962/1 50701861314/1
50701734194/1 50701386805/1 50701022249/1 50700581149/1 50690427702/1
50690327482/1 50689689552/1 50689231735/1 50688648755/1 50535472336/1
50514389446/1 50495681576/1 50493819773/1 49546696638/1 49412119532/1
49181011131/1 49171693134/1 49160064715/1 49159530898/1 49159516021/1
```
