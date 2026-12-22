# S08 final integration acceptance — 8 December 2026

> **Historical notice (22 December 2026, #440).** Open gates below for Workers AI, Tripo,
> World Labs, Zoo or a serverless GPU host are superseded. Decision D1 in the register of
> #439 rules out hosted model, CAD and generation services. The recorded evidence is
> unchanged.

This is an evidence snapshot for #2, #4 and #34, not a declaration that the
roadmap or every provider is complete. Main was refreshed through `3e2328e`;
#4/#34 remain closed and #2 remains open. Reviewed #80/#82/#84/#92/#96 and
S07's #93–#95/#97–#99 are in that main baseline. #88/#89 merged through their
parent stack; #87's verified `4d57c35` preserves both exact commits and awaits
main acceptance. The original composition is retained as immutable historical
evidence; the follow-up composition records the later code and integration fixes.
Statuses below are bounded to this inspected baseline, not a live PR-state feed.
This verification did not alter protected main, publish private design,
provision production services or run paid inference.

## Status definitions

| Status                                            | Meaning                                                                                                                                                   |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Implemented and verified                          | In the inspected main baseline, with the stated deterministic/browser evidence. This does not imply live-provider or professional-application acceptance. |
| Implemented but awaiting merge                    | Published implementation exists on a named PR; its local/CI evidence and integration scope are recorded separately from main.                             |
| Implemented but awaiting live-provider validation | Code/fixtures are verified, but genuine provider execution, quality or environment acceptance has not been established.                                   |
| Blocked by external dependencies                  | Required asset provenance, hardware, receiving application, resource or qualified specification is unavailable.                                           |
| Awaiting an owner decision                        | Product scope, price, account/hosting or permission requires the owner's actual decision; elapsed time is not consent.                                    |
| Still requiring engineering                       | Necessary integration is not implemented. Prerequisite decisions are named; portable modules and templates are not counted as the missing feature.        |

## Acceptance-criteria matrix

Each row concerns its stated criterion; a feature can have verified local code
and separate unfulfilled provider/operational criteria.

| Criterion / issues                                                                              | Status                                            | Evidence and precise boundary                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scene graph, canonical metres, operations, revisions, locks, undo/history #3/#7                 | Implemented and verified                          | Current main Worker/client suites; real local D1/DO/WebSocket browser flows. No display preference rewrites geometry.                                                                                                                                                                                                                                                                                                              |
| Studio selection/measurement/inspector/500-object flow #5                                       | Implemented and verified                          | Current main browser suite and existing resource/disposal regressions. Original official Meshy sample provenance/rendering is separately recorded on #5; licensed Khronos Draco/Meshopt/Basis fixtures cover compression.                                                                                                                                                                                                          |
| Approved design foundations #4/#34                                                              | Implemented and verified                          | Authorized local references and `design-system.md` agree on the six requested colors and both fonts. Required private artboards and final component sheet were already completed by S07. Representative comparison is not full 156-page visual QA.                                                                                                                                                                                 |
| World layer and per-object Dress routes #9/#12                                                  | Implemented and verified                          | Merged #43/#46/#90/#91, real local PLY/SPZ/SPLAT/KSPLAT/SOG loading, range/admission/cancel/retry and two-layer lifecycle. No actual World Labs output-quality/alignment acceptance inferred.                                                                                                                                                                                                                                      |
| Generated parts, IDs, hierarchy, material inheritance and replacement #23/#32                   | Implemented and verified                          | Merged #48/#67/#69/#71/#94/#97/#98, real authored GLB/local R2 editable-part workflows; confidence remains unavailable when absent and generated parts stay visual only. Malformed/mixed overflowing GLBs and invalid local shear are rejected without partial success; queued/retried cached source tasks are rechecked against creation-time retention. Provider semantic quality is a separate row.                             |
| Shared metric/imperial display and professional format units #2/#5                              | Implemented and verified                          | Merged #64 via #74; five-discipline browser checks, canonical metre snapshots and unchanged exchange-format unit contracts.                                                                                                                                                                                                                                                                                                        |
| MVR fixture transforms, positions, identity and grouping #16/#20                                | Implemented and verified                          | Merged #62 via #74; five independently parsed rigs plus injected orientation/unit failures. Parser success is not receiving-application compatibility or qualified XSD conformance.                                                                                                                                                                                                                                                |
| Review, handoff and build-sheet request identity/recovery #19/#20/#24/#34                       | Implemented and verified                          | Merged #85 and existing tests for late responses, revocation, clipboard refusal, retry progress and dimension-check ownership. Exact templates are not structural certification.                                                                                                                                                                                                                                                   |
| SAM host/runtime engineering #22/#31                                                            | Implemented and verified                          | Merged #50/#53/#68/#93; 37 CPU contract tests, mask/GLB/deadline/inventory/lock boundaries and existing static container CI. No checkpoint load, full CUDA build or inference.                                                                                                                                                                                                                                                     |
| Static-token MCP HTTP compatibility and version refusal #21                                     | Implemented and verified                          | Merged #95 and actual local HTTP/WebSocket browser operations; unsupported protocol versions fail explicitly. Token activity is not proof of a native connector installation.                                                                                                                                                                                                                                                      |
| Measured geometry and deterministic static LODs #17                                             | Implemented and verified                          | [#80](https://github.com/Scenographist/scenographist/pull/80), `cf2f30d`, merged into main via `aa67ac0`; actual counts/results/errors/bytes are separate from targets. Animation, unsupported export features and physical platform certification are not claimed.                                                                                                                                                                |
| Authored IFC profiles, explicit proxies, materials and schedules #18/#20                        | Implemented and verified                          | [#82](https://github.com/Scenographist/scenographist/pull/82), current `896f29a`, merged into main via `7d99b44`; all seven PR checks green. The warning insertion now composes with #80. Native IfcOpenShell schema/EXPRESS/tessellation evidence covers nominal authored geometry, not complete BIM semantics.                                                                                                                   |
| Independent export/document/CAD validation #20/#41                                              | Implemented and verified                          | [#84](https://github.com/Scenographist/scenographist/pull/84), `06d8924`, merged via `5d9bc16`; Khronos/OpenUSD/IfcOpenShell/ezdxf/OpenCascade/pypdf/CSV/JSON contracts and corruptions. Standalone glTF/OBJ/native DWG/FBX writers are not advertised. The qualified complete MVR XSD gate remains separate.                                                                                                                      |
| Provider jobs, host grants, retries and stale-result resilience #12/#31/#32                     | Implemented but awaiting merge                    | [#87](https://github.com/Scenographist/scenographist/pull/87), `4d57c35`, all nine checks green: 773 Worker / 185 client and 38 Chromium / three skips. Includes the existing #88 recovery and #89 request-correlation commits. Ancestry checking caught the nested-merge gap before final main acceptance. Mocks do not guarantee provider billing or live quality.                                                               |
| Deterministic full-browser fixture pacing                                                       | Implemented but awaiting merge                    | #88 is merged into the #87 parent stack, not the inspected main baseline. It owns legitimate registration pacing and independent measurement owners; this PR does not duplicate it or relax production limits. Fast standalone baseline runs exposed real registration 429s.                                                                                                                                                       |
| Deployment preflight and operational runbooks #6/#12/#31/#32/#41                                | Implemented and verified                          | [#92](https://github.com/Scenographist/scenographist/pull/92), `c35b8b8`, merged via `148b128`; 70 contracts, explicit targets, redacted GET-only inspection, local isolation, packaging and local restore/startup smoke. Missing real IDs/origin/routes/intent/secrets remain operational gates.                                                                                                                                  |
| Portable journey/exhibition/AV geometry #47                                                     | Implemented and verified                          | [#96](https://github.com/Scenographist/scenographist/pull/96), `2fff347`, merged via `91fe556`; explicit-input algorithms, five original fixtures, 40 files and independent readback. No saved planning discipline/lens is activated. The development cold-start issue is tracked separately below.                                                                                                                                |
| Current accessibility and privacy follow-up #2/#4/#34                                           | Implemented but awaiting merge                    | [#100](https://github.com/Scenographist/scenographist/pull/100): approved palette/fonts, native labels/list/resize references, keyboard focus/Escape, adjacent targets and phone action bounds. Three workflows inspect 21 states with no disabled axe rules. The actual failed CI artifact contained only the scalar summary; no screenshots, traces or raw reports were uploaded.                                                |
| Brief/vision model access, quality, context, latency and live recovery #6                       | Implemented but awaiting live-provider validation | Authored recordings and schema/ownership checks pass. Authorized current model/account access and real output measurements remain unverified; no successful live inference is invented.                                                                                                                                                                                                                                            |
| World Labs output alignment and semantic quality #12                                            | Implemented but awaiting live-provider validation | Actual provider-returned environments are still required. CC0/synthetic renderer fixtures do not substitute for them.                                                                                                                                                                                                                                                                                                              |
| SAM reconstruction quality, VRAM, latency and hosted acceptance #31                             | Implemented but awaiting live-provider validation | Requires the gated models and authorized GPU environment below; CPU/static checks are insufficient.                                                                                                                                                                                                                                                                                                                                |
| Tripo segmentation quality and intended part semantics #32                                      | Implemented but awaiting live-provider validation | Authored part fixtures and mocked provider jobs pass. Actual provider quality/confidence is not fabricated or inferred from a returned task ID.                                                                                                                                                                                                                                                                                    |
| SAM checkpoint access, approved full GPU lock/build and host #31                                | Blocked by external dependencies                  | Both checkpoint permissions and the actual CUDA/hosting environment remain outstanding. No paid host is provisioned and no lock is invented.                                                                                                                                                                                                                                                                                       |
| Physical-phone sustained performance/peak-memory acceptance #5/#12                              | Blocked by external dependencies                  | Desktop measurements and phone emulation are not physical-phone GPU or sustained-memory evidence.                                                                                                                                                                                                                                                                                                                                  |
| Professional receiving-application imports #16/#20                                              | Blocked by external dependencies                  | Vectorworks Spotlight, grandMA3, Capture, Depence and other required native applications/licences are not available here. ZIP/XML/native parser success does not prove an application import.                                                                                                                                                                                                                                      |
| Qualified complete MVR XSD contract #20                                                         | Blocked by external dependencies                  | The unmodified official XSD disallows provider Data content permitted by its prose. Preserve source provenance/warnings. The independent empty-ChildList interoperability fix below removes only the GroupObject diagnostic. Both generic GDTF profiles pass. No schema redistribution permission or complete DIN/application-import acceptance is inferred.                                                                       |
| Additional lizard original-provider-export evidence #5                                          | Blocked by external dependencies                  | Original-export provenance remains unverified. The separately established official Meshy original is valid evidence for its own sample; the lizard is not promoted to conclusive provider evidence.                                                                                                                                                                                                                                |
| Production infrastructure and coordinated live recovery                                         | Blocked by external dependencies                  | Checked-in placeholders and missing target configuration remain. The dated account-name audit is not proof of absence under aliases/other accounts. Local D1 witness restore is not full D1/R2/DO disaster recovery.                                                                                                                                                                                                               |
| Experiential preset versus new discipline #47                                                   | Awaiting an owner decision                        | S07's compatible-preset recommendation and S08's portable modules are ready; no breaking enum/API/schema decision is made independently.                                                                                                                                                                                                                                                                                           |
| Product pricing/permissions, deployment target and provider configuration #6/#8/#12/#31/#32/#41 | Awaiting an owner decision                        | Owner-approved product quote/register/model/hosting/data terms and credentials are required where missing. Existing confirmations are retained; this audit does not invent new prices or permissions.                                                                                                                                                                                                                              |
| World API retirement/migration #12                                                              | Awaiting an owner decision                        | Select the migration/retained-asset plan using the current primary notice. A replacement is not assumed API-compatible. No new generation is initiated.                                                                                                                                                                                                                                                                            |
| Zoo product scope and sandbox/host architecture #41                                             | Awaiting an owner decision                        | General custom modelling, creation/execution/export scope, downstream/data permissions and actual rate/quote remain unresolved.                                                                                                                                                                                                                                                                                                    |
| Integrated experiential planning UI/persistence/overlays/export adapter #47                     | Still requiring engineering                       | Depends on the owner's architecture choice. Pure schemas, algorithms and handoff prototypes do not count as a shipped discipline/lens.                                                                                                                                                                                                                                                                                             |
| General Zoo adapter and secure KCL execution runtime #41                                        | Still requiring engineering                       | Depends on the scope/permissions/host decision. Existing strict local rectangular CAD and reusable native validation contracts are separate delivered features.                                                                                                                                                                                                                                                                    |
| Development cold-import stability #2/#47                                                        | Implemented and verified                          | S07 [#101](https://github.com/Scenographist/scenographist/pull/101), current `f640de4` (functional fix `cc71b4d`), is in inspected main. Its exact dependency startup/no-reload fix is reused without duplication. Merging its shared workflow-only budget commit left all three tested content trees byte-identical. Portable APIs, filesystem restrictions and the owner architecture decision remain unchanged.                 |
| Empty MVR logical-position containers #2/#20                                                    | Implemented but awaiting merge                    | [Source `7f376a1`](https://github.com/Scenographist/scenographist/commit/7f376a1009600789a4c7ca1cbce7b0fc10aff376), stacked after #100. Explicit empty ChildList preserves logical-only positions under both prose and XSD representation. 31 MVR cases, five native rigs/26 objects/15 fixtures, three detected corruptions, and actual theatre/architectural queue/R2/direct-browser exports pass. Full XSD still fails on Data. |
| Strict rectangular CAD cut-opening minimum features #41                                         | Implemented and verified                          | S07 [#99](https://github.com/Scenographist/scenographist/pull/99), merged via `486b206`, retains the existing restricted schema and analytical/native readback contracts. New minimum-opening regressions are included in the current full suites. This is separate from general natural-language CAD and future sandbox/host scope.                                                                                               |

## Verification scope and reproducible composition

The versioned `s08-integration-manifest.json` pins inspected main, all eight PR
heads, the implementation candidate and the resulting local source tree. Merge
order is deliberate. It is a **verification-only composition**, not merged main,
a combined deployment or a new bulk implementation PR. The initial #80/#82
warning insertion conflict was corrected on #82 itself; the fresh composition
then merged every head without manual conflict resolution or dropped warnings.
The manifest also pins the follow-up main/provider/S07-startup/Studio/MVR composition.
Its application code snapshot precedes these acceptance-document updates.

```sh
# In a clean clone with the manifest's immutable commits available:
git worktree add --detach /tmp/scenographist-integration MANIFEST_BASE_SHA
# In that worktree, merge each manifest pullRequests[].sha in the recorded order,
# then the recorded implementationCandidate. Do not merge into protected main.
npm ci
npm run check
npm test
node --import tsx --test scripts/security-smoke.test.mjs
npm run test:deployment
npm audit --audit-level=low
npm run test:e2e
```

Use the existing pinned native export/MVR/CAD jobs and deployment smoke commands
for their specific checks. These commands require the composed checkout, which includes the pending
preflight and validator implementations. No command in this document authorizes provisioning,
paid inference, production DNS changes or deployment.

| Verification                         | Observed result and scope                                                                                                                                                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Latest inspected main CI `52aed24`   | All seven jobs passed in [run 48033372775](https://github.com/Scenographist/scenographist/actions/runs/48033372775).                                                                                                                                                                                   |
| Main-based implementation            | `72642a5`: 669 Worker tests / 163 client tests and all three TypeScript targets passed. Four report-privacy checks passed after the report-only metadata guard at `174e1b6`.                                                                                                                           |
| Latest verification-only composition | 762 Worker tests / 186 client tests; four TypeScript targets; three security checks; 70 deployment contracts; dependency audit zero.                                                                                                                                                                   |
| Complete composed Chromium suite     | **41 passed / three existing opt-in skips**, 3.9 minutes; no retries or failed cases. All 21 audited states had zero violations under the enabled axe rules. Includes decoder/resource lifecycle, World/Dress, segmentation, units, LOD, materials, MVR, handoff, review and scene-revision workflows. |
| Independent exports                  | Five GLBs: zero Khronos errors/warnings; six corruptions rejected. Native GLB/IFC/MVR/GDTF/USD/DXF corpus: zero failures. Document suite: 35 independent cases, zero failures.                                                                                                                         |
| Lighting rigs                        | All five independently parsed rigs passed; injected orientation loss and metre/mm errors were detected.                                                                                                                                                                                                |
| CAD / STEP                           | Eight strict custom-parametric pieces and four exact templates passed native dimensions/volume readback; each corpus rejected four deliberate corruptions. Provider calls zero; no general text-to-CAD or structural certification inferred.                                                           |
| Portable experience geometry         | Five fixtures, ten JSON files, 25 CSV files and five READMEs; zero readback failures; four rejected negative controls.                                                                                                                                                                                 |
| SAM CPU                              | All 37 CPU contracts passed; no checkpoints, GPU runtime or inference used. Static container validation is evidenced by actual CI, not a local CUDA build.                                                                                                                                             |
| Deployment packaging / local restore | Default, preview and production dry-run packaging passed without upload. A disposable local D1 export/restore preserved its exact witness row; compiled Worker health/environment, anonymous API denial and SPA checks passed. No remote deployment or full D1/R2/DO recovery was performed.           |

The full browser run pins candidate `72642a5` and source tree
`df99286c7628c93e1da30fa6083bae80504fd294`. The subsequent `174e1b6`
change only rejects incomplete report metadata; application code, fixtures and
browser tests are unchanged. Its four Node checks passed, and sanitizing the
actual full browser report retained 41 expected / zero unexpected / zero flaky /
three skipped with no failures. The manifest records both source trees and this
bounded delta; later acceptance-document commits are outside the code snapshot.

The follow-up composition is pinned at main `91fe556`, #87 `4d57c35`, S07 #101
`cc71b4d`, Studio candidate `af07397` and MVR source `7f376a1`, source tree
`3844476f7653cf2bd50ec114dda33a3b245591c8`. It merges without manual conflict
resolution and uses the exact unchanged installed lockfile. Follow-up results:

| Follow-up verification       | Observed result                                                                                                                                                                                                                                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full suites and types        | **774 Worker / 186 client tests**, all four TypeScript targets, four privacy checks, three security checks, 70 deployment contracts and audit zero.                                                                                                   |
| Cold-cache full Chromium     | **41 passed / three existing opt-in skips**, 4.0 minutes, no retries/failures. All 21 audited states passed the enabled axe rules; both theatre and logical-position architectural rigs traversed the actual queue/R2/direct-browser paths.           |
| Native exports and documents | Zero failures in the native corpus; 35 independent document cases passed.                                                                                                                                                                             |
| MVR                          | Five rigs / 26 source objects / 15 fixtures; orientation, metric conversion and empty-ChildList removal mutations all detected. The optional unmodified complete schema result still fails on provider Data.                                          |
| STEP                         | Eight strict custom pieces and four exact templates passed native dimensions/volume readback; each corpus rejected four corruptions. Zero provider calls.                                                                                             |
| Packaging and local restore  | Default/preview/production dry-runs exited without upload. Disposable local D1 preserved its exact witness row; compiled Worker environment/health, anonymous denial and SPA checks passed. No remote deployment or full disaster recovery performed. |

The main-based Studio branch after incorporating reviewed main and S07's exact
startup fix passed 726 Worker / 186 client tests, all four TypeScript targets,
and five cold gallery/import cases (26.3 seconds), with no late polygon-clipping
optimization/reload in the trace. No alternate Vite fix was implemented.

The initial standalone main-based fast Chromium run had 30 passed, three existing
skips and six fixture-registration 429 failures (three World and three new audit
cases), before those cases' assertions. The existing pacing remedy is in #88;
this branch does not duplicate it or relax authentication. Three focused audit
cases passed independently. The composed full-browser result is recorded above.
The unavailable optional original assets and opt-in hardware observation are
reported as skips, not successful provider/hardware validation.

The first PR CI browser job (`7a28286`, run `48037875316`) reached its existing
ten-minute job limit after 38 passing cases and three existing skips, with the
tablet/phone audits still pending. No assertion had failed. One passing combined
Draco/Basis lifecycle case consumed 3.4 minutes on that software Chromium runner.
The overall job budget is now 15 minutes for the expanded suite; all cases,
assertions, lifecycle cycles and individual test timeouts remain unchanged.
That cancelled run is not counted as complete CI verification. Final exact-head
CI evidence is recorded in the PR and issue updates.

The next CI run (`a362bf3`, `48039940231`) completed with 40 Chromium passes,
three existing skips and one failure: the newly merged portable-geometry test
lost its context during dynamic imports. All three accessibility cases passed.
A cold local trace confirmed late polygon-clipping discovery and an optimizer
page reload; that local case happened to complete before the race. S07 had
already opened #101 when ownership was refreshed before a config edit. Its exact
commit is reused, preserving all geometry/immutability assertions and adding its
no-reload guard. The actual failed CI upload was inspected: only
`public-summary.json`, with 40 expected / one unexpected / zero flaky / three
skipped and the failed test's scalar location/status/count. There were no images,
traces, raw logs or raw JSON reports. That failed run is not recorded as green.

## Design audit and privacy

The actual requested token values are `#07090b`, `#0a0d10`, `#e6e9ec`, `#a4abb3`,
`#8d959e` and `#53f7cc`. JetBrains Mono remains the interface face; Instrument
Serif remains the approved display face. Actual computed colors and loaded font
faces are checked in Chromium. Authorized private reference exports and
representative current desktop/phone captures were compared locally. No private
URL, source image or screenshot is included here. The full private project was
not exhaustively visually inspected or recreated.

Confirmed corrections retain the existing system: resizable panels, shared
palette dock, three-step export, responsive build-sheet dialog and workshop
units remain intentional differences. The audit fixes invalid resize references,
unnamed/invisible keyboard history menus, malformed list nesting, low-contrast
empty text (2.99:1 before correction), small adjacent toggles/check rows/close
controls, an unfocusable scroll region, visible-name mismatches, fast command/help
Escape and a clipped phone-header action. The six colors and typography are not
redesigned. The mechanical detector returned no findings on the changed UI set.

Raw Playwright JSON can embed base64 image attachments. CI therefore uploads only a
whitelisted diagnostic summary: no screenshots, traces, raw JSON, logs, DOM,
error messages or private URLs. Four Node regression tests include malicious/private
attachment and error content, unsafe locations, incomplete statistics and missing/truncated reports.
Optional local captures remain outside the repository and are disabled in CI.

The new automated checks use the [official axe Playwright API](https://github.com/dequelabs/axe-core-npm/tree/develop/packages/playwright),
exact test-only version 4.14.1. The 24 px minimum and spacing checks follow
[WCAG 2.2 SC 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html),
not a blanket 44 px redesign. Zero detected violations in these states does not
establish complete WCAG conformance, assistive-technology acceptance or keyboard
access to every possible 3D operation. Existing failure/revocation/clipboard,
measurement, native part geometry and resource-lifecycle workflows remain required.

| Audit dimension          | Internal score / 4 | Evidence and limits                                                                                                                          |
| ------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Accessibility            | 3                  | 21 automated states, names/roles/focus/keyboard recovery and target checks; broader assistive-technology/manual assessment remains separate. |
| Performance              | 3                  | Shared renderer/resource tests and existing object-budget workflow; no new sustained or physical-phone certification.                        |
| Responsive behavior      | 3                  | Desktop/tablet/phone workflows and explicit header-action bounds; no claim about every device/content combination.                           |
| Theming                  | 4                  | Requested measured values and actual locally loaded approved fonts; preserves documented semantic exceptions.                                |
| Implementation integrity | 3                  | Real scene/package/review flows, unchanged source geometry and truthful unavailable states; live external criteria remain explicit.          |

The 16/20 internal rubric is a bounded engineering review, not a compliance or
visual-design certification. #2 must remain open for its outstanding criteria.
