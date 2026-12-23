# Direction inventory for #440 (22 December 2026)

This is the search and classification that #440 asks for, and its check of seven
pull requests. The owner ratified the direction (decision D1) in the working
session on 22 December 2026, after the search was made. The replacement text is
posted as one comment on each issue for the owner to apply. No issue title or
body was edited. The register row in #439 is for the owner to fill in, and this
page should not merge before that.

"The direction" below means the one #440 describes: rent raw GPU compute, and
call no hosted model, CAD or generation service.

## Search

- Read at 2026-12-22T15:37Z: the bodies of all 182 open issues, and every tracked file under `docs/` at main `b948c28b`.
- Pattern, case-insensitive, one hit per line:

```text
meshy|tripo|world ?labs|\bzoo\b|openai|gemini|hugging ?face|runpod|workers ai|hosted|owned hardware|owned gpu|owned farm
```

| Class | Issue lines | Docs lines |
| --- | --- | --- |
| Earlier direction | 39 | 93 |
| Current code | 11 | 59 |
| Already consistent | 101 | 16 |
| Source or dated evidence | 4 | 75 |
| Other meaning | 14 | 25 |
| **Total** | **169** | **268** |

#440 names two classes. Three more were needed, because most hits are neither:

- **Earlier direction:** tells the reader to use a retired vendor, Workers AI or owned hardware, or keeps a gate open for one. These need new text or a historical notice after D1.
- **Current code:** points at code that another issue removes or replaces. Keep.
- **Already consistent:** excludes hosted services or says a vendor is superseded.
- **Source or dated evidence:** a link, a licence source or the record of a past run.
- **Other meaning:** for example a CI runner hosted by GitHub, or a door hosted in a wall.

## Result

- **Issues with a hit that needs replacement text (10):** #2, #6, #31, #41, #150, #375, #391, #392, #393 and #394. The second search below adds #360, #361, #363 and #388.
- **Docs that state the earlier direction (16):** listed in the tables. Of the five that #440 names, `providers.md`, `custom-cad.md` and `provider-decisions-2026-12-09.md` qualify, `s01-provider-validation.md` holds only compatibility evidence and `s08-provider-security.md` has no hit.
- **Mixed documents:** `deployment.md`, `image-layout.md`, `parts-materials.md` and `world-layer.md` also describe current behaviour. The notice sits at the section concerned, or names the lines it covers.
- **Named in #440, "no change":** #5, #376, #387, #389 and #390 have no hit. #132 has none either, but gets the new body that #440 asks for separately.
- **Named in #440, but no hit states the earlier direction:** #32, #373 and #379.
- **Outside the search terms:** #372 still names an "allowed Cloudflare capability" as a destination, which #440 wants removed. No search term matches that line, so it is not in the tables, and #372 needs replacement text too.

### Second search

The terms in #440 miss "owned-GPU", "owned node", "owned agent" and
"Cloudflare model", and titles were not searched. A second search of the same
182 open issues for those words, read by hand, found these further passages. All
state the earlier direction, and each has replacement text.

| Source | Lines | Reason |
| --- | --- | --- |
| #6 | 2 | Heading: AI assistance "on Cloudflare" |
| #31 | title, 2, 11, 13, 21, 35 | "Owned" GPU, node or machine; an open task to choose a GPU host |
| #41 | 38, 46, 48 | Headings and a task of the open Zoo request |
| #150 | 23, 32, 103, 106, 110, 118, 121, 122, 141, 154 | "Owned" or dedicated GPU, Cloudflare AI assistance and model pricing |
| #360 | 11, 15, 27 | Cloudflare model rates and "owned-GPU" tariffs |
| #361 | 2, 4, 11, 13, 23, 27, 36, 37 | Built around the price of Cloudflare model usage |
| #363 | 9 | "Owned-node" uploads |
| #372 | 6 | "Allowed Cloudflare capability" as a destination |
| #388 | title, 1, 6, 18 | "Owned" hardware, agent or host |
| #391 | 1 | "Owned executor" |
| #392 | title, 1 | "Owned" sequence and executor |
| #393 | title, 6, 10, 20 | "Owned" farm or node |
| #394 | 8 | "Approved M1 baseline", which was Workers AI |

## Pull requests

All seven merged after #440 was written, so each was checked at its merged head.

| PR | Head | Hosted call added by the change | Finding |
| --- | --- | --- | --- |
| #400 | `b6a6e3ed` | No | `localRuntimePolicy.allowsHost` returns false for every host. The description still says in one place that it "allows Cloudflare-hosted Workers AI only", and corrects this further down. #372 can reuse the refusals before a run is stored, and the separate readiness reasons |
| #412 | `89ba0b5f` | No | Corpus evaluation. No runner calls a model |
| #413 | `1ea19f30` | No | The comparison stays blocked, because it expects a Workers AI baseline. The second baseline is the owner's choice (D6) |
| #424 | `3a5fbf05` | No | Acceptance fixture only |
| #427 | `74b4ac66` | No | A test uses the stored Workers AI rate card. It settles usage and calls nothing |
| #430 | `dfd381aa` | No | Effect rehearsal without a network call |
| #438 | `e879fc85` | No | Offline runner; its contract excludes a hosted model |

The rest of the code at every one of these heads could still call hosted hosts:
`meshy.ts`, `tripo.ts`, `worldlabs.ts`, `sam3d.ts` and five `AI.run` calls were
present in each. That is the work of #372, #442 and #453.

**For #372:** the policy from #400 guards the brief breakdown only. At main
`b948c28b`, `worker/services/sceneCommands.ts` and `worker/services/generation.ts`
(images, prompt refinement and chat) contain `AI.run` calls that do not consult it.

## Still to do

- The owner fills in the D1 row in #439, then applies or rejects each proposal.
- The owner decides D23. A draft user notice, with the date and credit treatment left blank, is posted on #440.
- After that: run both searches again and record the output here.

## Every hit

This is the output of the first search. Line numbers are lines of the issue body,
or of the file at `b948c28b` before the notices were added. Issue bodies can change
after this date.

### Issues

| Source | Lines | Class | Reason |
| --- | --- | --- | --- |
| #2 | 4 | Earlier direction | Workers AI assists and is the baseline |
| #2 | 6 | Earlier direction | Calls rented GPU procurement superseded; must allow raw rental |
| #2 | 117–119, 123 | Earlier direction | Technology pick naming a retired vendor |
| #2 | 121 | Earlier direction | Assumes Workers AI next to an outside GPU host |
| #2 | 122 | Other meaning | Self-hosted open weights; D6, not a hosted service |
| #2 | 144–145, 147, 151 | Source or dated evidence | Research link |
| #6 | 4, 9, 11, 17, 27, 32, 98, 154, 159 | Earlier direction | Specifies a Workers AI model or binding |
| #6 | 45, 84 | Current code | Describes the test runtime around the current binding |
| #31 | 4 | Earlier direction | "Owned GPU"; calls hosted GPU superseded |
| #31 | 6 | Earlier direction | Session title names Workers AI |
| #31 | 11, 21 | Current code | Current RunPod path to be replaced |
| #32 | 4, 13, 25 | Already consistent | Already excludes hosted segmentation |
| #32 | 19 | Current code | Current Tripo route |
| #41 | 4 | Already consistent | Says Zoo is superseded |
| #41 | 36, 39, 43–44, 47, 49 | Earlier direction | Older section still asks for Zoo access, terms or price |
| #150 | 4, 24, 101 | Earlier direction | Workers AI assistance or Cloudflare-hosted interpretation |
| #150 | 6, 15, 80, 99 | Earlier direction | "Owned" GPU, hardware or farm |
| #150 | 119, 121–123 | Already consistent | Row already replaces the hosted service |
| #150 | 132 | Other meaning | Local and hosted test environments |
| #361 | 33 | Other meaning | Competitor price link |
| #372 | 6 | Current code | Implicit Meshy default (removed by #681) |
| #373 | 8 | Already consistent | Excludes hosted geometry |
| #373 | 16 | Current code | Current Meshy default in Dress |
| #375 | 1, 18 | Earlier direction | Pinned Workers AI baseline or session title |
| #378 | 18 | Already consistent | Excludes hosted CAD |
| #379 | 16 | Current code | Current World Labs route |
| #379 | 22 | Already consistent | Requires zero hosted requests |
| #388 | 6 | Current code | Current RunPod entry points |
| #388 | 10 | Already consistent | Requires zero hosted calls |
| #391 | 10 | Earlier direction | "Owned GPU" |
| #392 | 10, 18 | Earlier direction | "Owned GPU" |
| #393 | 16 | Earlier direction | "Owned farm" and Workers AI cue drafting |
| #394 | 1, 14 | Earlier direction | Workers AI baseline or session title |
| #417 | 14 | Already consistent | Needs no hosted service |
| #439 | 7, 21, 25, 44, 88, 106–107, 119, 129, 132–134, 146, 165, 218, 271, 286, 297, 302, 335, 338, 355, 357, 359, 363, 366, 382, 408, 425 | Already consistent | The plan that proposes the direction |
| #440 | 5, 9–10, 18–20, 24–28, 41 | Already consistent | This work order |
| #441 | 3, 18 | Already consistent | Forbids hosted services |
| #441 | 7, 20 | Current code | Points at the current vendor register |
| #441 | 29 | Other meaning | Hosted CI (D10c) |
| #442 | 3, 5, 9, 12, 14, 20, 22, 29–30, 34 | Already consistent | Work order that removes the paths |
| #443 | 12, 28 | Already consistent | Excludes managed inference |
| #444 | 20, 30 | Already consistent | Excludes hosted services |
| #445 | 17 | Already consistent | Excludes hosted services |
| #446 | 5, 31 | Already consistent | Excludes hosted services |
| #447 | 5, 9, 15, 17, 34, 43 | Other meaning | Hosted registries or hosted CI |
| #447 | 25 | Already consistent | Excludes hosted services |
| #448 | 3, 16 | Already consistent | Excludes hosted services |
| #448 | 11 | Other meaning | Hosted CI |
| #449 | 31 | Already consistent | Blocks hosted inference |
| #450 | 5, 14, 27 | Already consistent | Excludes hosted observability and APIs |
| #451 | 9, 34 | Already consistent | Excludes hosted services |
| #453 | 5, 10, 12, 14, 18–19, 21, 26, 28, 38–39 | Already consistent | Work order that deletes the code |
| #454 | 7 | Already consistent | Excludes hosted services |
| #455 | 7, 9, 31 | Already consistent | Excludes hosted services |
| #456 | 9 | Already consistent | Excludes hosted services |
| #465 | 3 | Other meaning | Hosted CI runs |
| #468 | 3 | Other meaning | Hosted CI runs |
| #487 | 59 | Other meaning | Hosted CI runs |
| #543 | 11 | Already consistent | Keeps hosted inference off |
| #553 | 7, 14 | Already consistent | Keeps hosted models off |

### Docs

Paths are under `docs/`.

| Source | Lines | Class | Reason |
| --- | --- | --- | --- |
| `assistance-models.md` | 7, 66–67, 69 | Already consistent | Refuses hosted models |
| `assistance-models.md` | 29, 31 | Source or dated evidence | Source link |
| `billing-live-configuration-checklist.md` | 11 | Earlier direction | Prices Workers AI usage |
| `billing-live-configuration-checklist.md` | 13 | Source or dated evidence | Source link |
| `breakdown-evaluation.md` | 72, 81, 128, 507 | Source or dated evidence | Dated evaluation evidence |
| `breakdown-evaluation.md` | 511 | Earlier direction | Open gate for the Workers AI model and binding |
| `breakdown-proposal.md` | 23 | Current code | Current Workers AI request |
| `breakdown-proposal.md` | 29 | Already consistent | Zero hosted inference |
| `build-sheet.md` | 106–107, 109 | Earlier direction | Zoo is the waiting route for pieces without a template |
| `calibrated-layout-fixture.md` | 7 | Earlier direction | "Owned GPU" |
| `capabilities.md` | 31 | Already consistent | Hosted inference forbidden |
| `ci-qualification-2026-12-21.md` | 50, 52, 57 | Other meaning | Hosted CI |
| `contracts/capabilities.v1.json` | 28, 37, 39, 42, 46, 48, 51, 55, 64, 152, 161, 163, 166, 170, 172, 175, 179, 188, 276, 285, 287, 290, 294, 296, 299, 303, 312 | Current code | Contract fixture of current capabilities |
| `coordination/2026-12-21-integration-handoff.md` | 32, 36 | Already consistent | Records that no hosted model was used and that D1 is blank |
| `custom-cad.md` | 78, 90–91 | Earlier direction | Zoo as a candidate route |
| `deployment.md` | 25, 210, 221 | Current code | Operating instructions for current code |
| `deployment.md` | 229–232 | Earlier direction | Open owner gates for retired vendors |
| `design-reconciliation.md` | 30 | Current code | Current Tripo split |
| `design-reconciliation.md` | 138, 140 | Source or dated evidence | Sample provenance |
| `engine-handoff-qualification.md` | 9, 32 | Other meaning | A door hosted in a wall |
| `first-party-execution-audit.md` | 9–13, 17, 19 | Current code | Audit of current paths |
| `free-breakdown-authoring.md` | 5, 43–44, 74 | Already consistent | Manual path without hosted models |
| `gpu-commissioning-runbook.md` | 17 | Already consistent | No provider endpoint |
| `handoff-packages.md` | 9 | Already consistent | No model call |
| `handoff-packages.md` | 334, 336–337, 374 | Current code | Current provider output formats |
| `image-layout.md` | 27, 41, 60 | Current code | Current RunPod host |
| `image-layout.md` | 83–84 | Earlier direction | Tells the owner to get Hugging Face weights and RunPod Serverless |
| `intelligence/authority-matrix.json` | 14 | Other meaning | GitHub-hosted runner |
| `intelligence/resource-plan.json` | 241 | Other meaning | Price source note |
| `intelligence/resource-plan.md` | 193 | Other meaning | Price source note |
| `intelligence/threat-model.md` | 62 | Other meaning | GitHub-hosted runner |
| `native-starter.md` | 47 | Already consistent | No hosted geometry |
| `parts-materials.md` | 27, 48 | Earlier direction | Names Tripo as the provider, with its price open |
| `parts-materials.md` | 29–31, 45, 85, 89, 127 | Current code | Current Tripo segmentation |
| `pricing-catalog.md` | 80–81, 87 | Current code | Current Workers AI price rows and margin |
| `project-workload-cost.md` | 20 | Other meaning | Hosted Worker workloads |
| `provider-decisions-2026-12-09.md` | 14–16, 44–46, 51, 56, 58, 63, 75, 81, 83, 91, 98, 113–114, 124 | Earlier direction | 9 December owner requests for retired vendors |
| `providers.md` | 25–26, 37, 40–42, 46, 50, 53, 58, 65, 68, 70, 83, 85, 91, 101, 103, 131, 136, 148, 178, 196, 201, 213–214, 228, 232–234, 236, 241, 255, 266, 273–274, 278, 288, 297, 299, 301 | Earlier direction | Register of the retired vendors |
| `raw-gpu-provider-review.md` | 26 | Already consistent | Excludes managed inference |
| `receiving-tools.md` | 375, 428 | Other meaning | A door hosted in a wall |
| `receiving/2026-12-11-godot.json` | 59, 245, 319, 339 | Other meaning | A door hosted in a wall |
| `receiving/2026-12-12-godot-edges.json` | 228–229, 322, 339, 402–403 | Other meaning | A door hosted in a wall |
| `receiving/2026-12-21-engine-handoff.json` | 265–266 | Other meaning | A door hosted in a wall |
| `reconstruction-fit.md` | 57, 87 | Earlier direction | "Owned hardware" |
| `recovery-drills.md` | 185 | Source or dated evidence | Dated evidence |
| `s01-provider-validation.md` | 8, 11, 45, 66–67, 86–87, 96, 98, 116 | Source or dated evidence | Compatibility evidence on a public Meshy sample |
| `s01-scene-audit.md` | 125 | Source or dated evidence | Dated evidence |
| `s07-roadmap-validation.md` | 90, 93, 102, 184 | Earlier direction | Open gates for retired vendors |
| `s08-glb-validation.md` | 29, 31, 53–54, 85 | Source or dated evidence | Dated evidence |
| `s08-integration-acceptance.md` | 33, 35, 58 | Source or dated evidence | Dated evidence |
| `s08-integration-acceptance.md` | 51–53, 63, 65 | Earlier direction | Open gates for retired vendors |
| `s08-material-integrations.md` | 5, 20 | Current code | Current Tripo split |
| `sam3d-work-ledger.md` | 104 | Earlier direction | Open gate for a RunPod endpoint |
| `scene-foundation.md` | 79, 139 | Source or dated evidence | Source link or dated evidence |
| `scene-foundation.md` | 124 | Current code | Current Workers AI breakdown |
| `session-handoffs/2026-12-14/A1.md` | 7, 16, 20, 25, 34, 48, 72 | Source or dated evidence | Dated session record |
| `session-handoffs/2026-12-14/A3.md` | 13, 15, 32 | Source or dated evidence | Dated session record |
| `session-handoffs/2026-12-14/A4.md` | 3, 8–9, 11–13, 28 | Source or dated evidence | Dated session record |
| `session-handoffs/2026-12-14/A5-baseline.csv` | 5, 56, 61, 67, 102 | Source or dated evidence | Dated session record |
| `session-handoffs/2026-12-14/A5.md` | 12, 26 | Source or dated evidence | Dated session record |
| `session-handoffs/2026-12-14/B1-study-and-decisions.md` | 36, 54 | Source or dated evidence | Dated session record |
| `session-handoffs/2026-12-14/B1.md` | 64, 67, 241 | Source or dated evidence | Dated session record |
| `session-handoffs/2026-12-14/S08-B1-B5.md` | 51, 310, 327, 329 | Source or dated evidence | Dated session record |
| `session-handoffs/2026-12-21/CODEX-13.md` | 9–10, 18–19 | Source or dated evidence | Dated session record |
| `sound-effects.md` | 25, 45 | Earlier direction | "Owned" GPU or hardware |
| `super-admin.md` | 784 | Other meaning | Test stub |
| `world-layer.md` | 65, 152, 182, 195 | Source or dated evidence | Source link or dated evidence |
| `world-layer.md` | 134, 161, 211 | Earlier direction | Open gate for live World Labs validation |
| `world-yaw-validation.md` | 29, 69–70 | Source or dated evidence | Dated evidence |
