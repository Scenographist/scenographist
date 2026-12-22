# Integration handoff · 21 December 2026

The baseline is [main at b0e4b44840a9d7805c7d242fe53fa99ffddad7dd](https://github.com/Scenographist/scenographist/tree/b0e4b44840a9d7805c7d242fe53fa99ffddad7dd). This handoff records review order and verification for #2, #150, #487 and #621–#632. It does not change source behavior, CI policy, approval records or deployment configuration.

## Restore the shared validation base

The [main CI run](https://github.com/Scenographist/scenographist/actions/runs/50675808327) passed both Studio shards and the receiving, parser, device-software and deployment-preflight jobs. Its [validate job](https://github.com/Scenographist/scenographist/actions/runs/50675808327/job/156370241640) failed the intelligence Worker DLQ cron fixture. It expected `23 3 * * *` and observed `17 3 * * *`. Subsequent validation artifacts were absent and the aggregate gate failed. A draft with the same log signature still has an uncompleted full gate.

[PR #679](https://github.com/Scenographist/scenographist/pull/679) owns the repair. An independent run of `npm run test:intelligence-worker` in a detached worktree at `13f12496466c9ba6af59e14710490d72b0da5b91` passed all 78 synthetic tests. Review the existing PR, then use a freshly observed main run to distinguish inherited failures from changes in downstream drafts. #601 remains open for its remaining acceptance.

## Reconcile stacks before retargeting

| Lane | Observed integration gap | Review handoff |
| --- | --- | --- |
| Collector and CI24 | #684 is stacked on #678. A local `git merge-tree --write-tree` at #678 `f239c710a93005bfe83075c818b309699ca2c8f0` and #684 `6295e0bf75299a1b3a12a57c22fb109096502e6d` reproduces conflicts in the collector and backfill modules and their two docs. The 12-case CI24 receipt names an earlier base. | Keep Session 03's current collector changes and have CODEX-02 carry the qualification-only delta. Rerun CI24 on the composed SHA. Older rerun discovery and attempt attribution remain separate from a green fixture. |
| Native world and CAD | #685 is stacked on #683. #683 and #688 merged cleanly in a local tree rehearsal. #688 with #689 and #689 with #692 also merged cleanly at the audited heads. | Resolve the open review on #683. Exercise persisted composition, CAD history and frozen output together on the composed runtime. Rebind receiver evidence to the resulting take and artifact digests. |
| Fleet | #695 is stacked on #694. CAD #688 adds D1 0030, fleet #694 adds 0031, and #695 adds 0032. | Keep all three additive migrations and record their immutable bytes in order. Rehearse against a disposable migration copy before attempting any deployment. Fixture leases do not supply real hardware evidence. |
| CI integration | #680, #686, #693 and #699 share the main CI workflow. Local tree rehearsals for #680/#686, #686/#693 and #693/#699 merged cleanly. | Recheck each composed workflow's job and artifact boundaries. Clean text merges do not establish gate semantics. Preserve the open CodeQL review threads on #687. |
| Intelligence receipts | #710 is stacked on #709. #649 merged to the memory side branch, and its merge commit is absent from audited main. #717 carries its authored curriculum change forward. | Review #709 before retargeting #710. Review the lineage in #717 without treating #649 as delivered to main. Real staging receipts and independent admission remain separate. |

## Independently replayed roadmap and CI cases

At the baseline, 112 local Worker tests passed across `roadmap-workflow.test.ts`, `export-recovery.test.ts`, `export-take-identity.test.ts`, `billing-order.test.ts` and `billing-atomic.test.ts`. The roadmap fixture uses recorded assistance in five disciplines and exercises revisioned editing, reopen, access denial, review approval, build sheets, downloads and handoff creation. Browser interaction, physical devices and professional receiving use separate evidence.

| CI issue | Evidence for the tracker |
| --- | --- |
| #469 | A fault on the second dispatch in the 101-file fixture recovered one complete package. The recovery cases also preserve first-written bytes. |
| #470 | A transient D1 read is processed once. An unrecoverable read is recorded for repair or left for the DLQ. |
| #472 | Locally signed synthetic deliveries with tied order and early linking converge. Replay has one account effect. |
| #488 | An interrupted package retains the captured take name across a rename. A new package reflects the renamed take. |

The original closure PRs for those four cases are [#508](https://github.com/Scenographist/scenographist/pull/508), [#507](https://github.com/Scenographist/scenographist/pull/507) and [#513](https://github.com/Scenographist/scenographist/pull/513). This replay did not interact with Stripe, a hosted model, staging or physical hardware.

## Release and owner gates

- #439's owner register records no approval in D1, D16, D22 or D23 at the audit snapshot. Keep the hosted-policy and legacy quarantine changes in review. Maintain the rental, data, runtime, egress, fund and retention gates in the same register.
- The exact 1 mm inclusive rule is recorded in #494 and implemented in #667. #691 has the follow-up schedule receipt. Main acceptance for #493 and #494 remains open.
- #613 reports 162 original staged IDs, 65 unresolved historical rows and 20 resource references without an original catalogue entry. Its [evidence comment](https://github.com/Scenographist/scenographist/issues/613#issuecomment-7897261920) reports zero independently rights-verified or admitted items. Staging and admission remain separate.
- Keep #147 physical device and assistive technology acceptance, #31/#479 real CUDA and checkpoint validation, #132 isolated Stripe validation, #131 verified staging restoration and #150's professional receiving and new-user observations explicitly gated. Offline and synthetic receipts are available where their issue cites them.
- #457 remains owner-controlled. #723 records a proposed rules rehearsal and capacity evidence. This handoff does not make a protection setting change.

## Handoff changes during the audit

The remote refresh added #728–#730 from CODEX-12. Review the unconfirmed-upload cleanup (#728) against the existing bounded retries and cancellation evidence, and the stored-receipt change (#729) against the conformance receipt lane in #693. #730 adds the runtime release-pair guard and route recovery. Its release identity can feed the deployment-evidence work in #710. Retain the distinction between a simulated check and an observed staging or production result.

The December 15 tracker comments describe #529, #531 and #532 as drafts. Those PRs and #522–#528 are now merged to main. Their cited local and receiving fixtures remain valid at their original commits. Use the current product and hardware gates above for any newer acceptance claim. The claim comment on #588 uses the label SCENO-INT-07. The issue titles label #588 SCENO-INT-08 and #587 SCENO-INT-07. Use issue numbers for ownership.

## Additional CI failures with a distinct signature

| Draft | Failure that still needs attention |
| --- | --- |
| #685 and #708 | Both reported an axe incomplete `aria-valid-attr-value` result on the mobile brief and lost-viewport flows. Keep the assertion and diagnose the controlling element and live panel together. The shared symptom does not identify the origin. |
| #696 | Workflow lint reports the undiscovered native agent posture test. The device-software job also failed to find the Settings Account button and reported an unapproved skip. Treat device acceptance independently from test discovery. |
| #718 | Three paced-link GLB recovery cases exceeded the single-transfer assertion following interrupted requests. Preserve the authorization checks and measure cancellation and request reuse when reviewing the change. |

[PR #732](https://github.com/Scenographist/scenographist/pull/732) adds only native agent test invocation and the matching discovery update on top of #696. At `de64f7710eff1a1de366f49839b4ad097a3ba65b`, all 37 agent/posture tests and 27 discovery/gate tests passed locally. The wider lint suite passed 122 of 123, with the unchanged build-size synthetic comparator also failing on clean main. #699 and #732 conflict in the discovery exception list. A disposable composition retained both test commands, removed the agent and render entries those commands cover, and passed all 27 discovery/gate tests.
