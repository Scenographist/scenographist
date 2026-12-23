# Roadmap consolidation — 2026-12-08 (#2)

> **Historical notice (22 December 2026, #440).** Remaining items that wait for Workers
> AI, Meshy, Tripo, World Labs, Zoo or a serverless GPU host are superseded. Decision D1
> in the register of #439 rules out hosted model, CAD and generation services. The
> recorded evidence is unchanged.

This audits original acceptance criteria, including closed issues. Implementation,
authored recordings, actual browser/file checks and external acceptance are
distinct evidence. The roadmap remains open. No paid generation, infrastructure
provisioning, gated-model acceptance or private design publication was performed.

## Renewed consolidation snapshot

The renewed audit reviewed the original criteria in #3–#24 and #34, including
closed issues, against current code, regression tests and issue comments. A
closed first deliverable does not establish the live-provider acceptance tracked
by #5/#6/#12/#31/#32/#41/#47. #4 and #34 retain their verified closed states;
#2 remains open. Subsequent exact-head/main results are recorded in the
[consolidated issue report](https://github.com/Scenographist/scenographist/issues/2#issuecomment-7514521429).

The starting main `c655128` passed all nine checks. #107/#110/#114 add inherited
material handoffs, source-scene/opaque-ID validation and Studio-consistent hidden
part analysis without changing discipline values or registering a planning lens.
The planning corpus now has 53 authored files and six rejected negative controls.
#119 then corrected the actual expired-reviewer-socket gap described below. Its
verified integration head `9e384cf` includes main `728fe97`, preserving #104's
landing work, #108's queue and the exact #109 MVR carry-forward. #105's component
work subsequently joined the main into which #119 merged. These are integration
records, not a claim that every pending frontend PR is merged.

| Renewed check | Observed result and boundary |
| --- | --- |
| #119 exact-head CI | [CI48071150505](https://github.com/Scenographist/scenographist/actions/runs/48071150505) and [geometry48071150497](https://github.com/Scenographist/scenographist/actions/runs/48071150497): all nine checks; 802 Worker / 222 client / 37 SAM CPU / three security / 70 deployment tests; four TypeScript targets, production build, zero dependency findings; 42 Chromium passed / three intentional skips (7.7 min). |
| Local complete workflows | 801 Worker / 200 client before concurrent queue/landing/MVR integration, with all five recorded brief-to-handoff cases. Full actual Chromium: 42 passed / three skips (6.4 min), including timed anonymous review expiry and real local storage/sockets. Counts are dated results, not interchangeable heads. |
| Native handoff readers | Pinned MVR/GDTF, DXF, IFC/EXPRESS, OpenUSD, GLB, PDF and JSON/CSV readers pass, including 35 extended cases and corrupt controls. OpenCascade reads eight custom and four template STEP references with analytic bounds/volume checks. Current #109 rig fixtures and orientation/unit/empty-container controls pass. |
| Local environment correction | The old local IFC parser environment initially lacked the already-pinned pytest dependency. Installing the repository requirements resolved it; the initial failure is not reported as an exporter success. |
| Concurrency control | A local run overlapping heavy suites recorded four existing five-second timeouts and an obsolete direct-reviewer fixture. The fixture now authenticates a real review link. The complete rerun uses two local Workers slots; every original timeout/assertion remains unchanged. |

The three browser skips are two optional original-provider assets and an opt-in
hardware observation. They are not successes or physical-phone GPU evidence.
The initial audit also recorded one phone-export color-contrast failure (40
passed, one failed, three skipped). Targeted/repeated audits and the complete
rerun did not reproduce it. No CSS root cause or contrast fix is claimed. Audits
now assert outgoing dialog teardown before the next phase and preserve uniquely
named failed-node JSON in the opt-in private directory, so subsequent runs cannot
overwrite that evidence. `SCENOGRAPHIST_PRIVATE_AUDIT_SCREENSHOTS=0` retains JSON
without adding screenshot timing. CI still disables private captures and public
failures contain rule/counts only; no rule, state or timeout is removed.

The stale-branch review retains all worktrees. Patch-equivalent brief evaluation
and squashed reconciliation/import-provenance changes were checked against main,
including stable PDF metadata and conservative asset/descendant provenance. A
branch head missing from main's ancestry is not alone a lost implementation;
no unmerged work or private artifact was deleted. Design-publication/provider permissions and future deployment decisions are not
inferred from branch labels or parser success.

## Delivered work and integration

The original assigned PRs #43, #45, #46, #48 and #50 are merged. Unique World and
Dress route fixes were preserved; the editor and scene graph were not rebuilt.
S07 subsequently delivered #54, #56, #65–#70, #72–#74. S08's #71 material work is
merged and preserved. #74 retains the original #58, #60, #61, #62 and #64 commits;
GitHub marked those PRs merged automatically. #59 is also merged. No unmerged
branch was deleted and no active session's worktree was changed.

Security #75 and design acceptance #76 merged after all seven CI jobs passed.
A separate build/test dependency follow-up removes the remaining development-tree
advisories and checks the full dependency tree in CI. Its final merge/CI status
is recorded in the accompanying #2 issue update; an open PR is not completion.

### Renewed engineering checks

#81/#83/#85 completed the renewed design and asynchronous UI audit; #86 hardened
brief persistence and evaluation; #90/#91 completed the renewed World boundary
fixes. #93 merged the SAM host validation/installation/diagnostics fixes with 37
CPU tests and all seven PR/post-merge checks passing. #94 merged split-progress
recovery after two failed-before regressions and all seven PR checks; exact
post-merge evidence is maintained in the #32/#2 issue updates. No paid model
results or private design artifacts are implied by those checks.

The subsequent MCP audit reproduced an HTTP transport defect: a valid edit with
an unsupported `MCP-Protocol-Version` executed rather than returning 400. The
header guard now refuses it before RPC dispatch, including empty/combined header
values and unsupported GET/DELETE revisions, while preserving authentication,
both advertised 2025 versions and headerless negotiation. This implements the
existing protocol's requirement, not new 2026/OAuth/native-client conformance.

| Area / original issues | Verified engineering | Remaining acceptance boundary |
| --- | --- | --- |
| Scene foundation #3 | Strict shared document, object hierarchy, metre coordinates, server provenance, D1/DO persistence, revisions, operation history, lock/bounds/overlap validation, authorization and concurrent/live writes | Production deployment is a separate operational action |
| Studio #5 and Blockout #7 | Selection, numeric/gizmo transforms, rollback, measurement, hierarchy, undo/history, four modes, recovery, saving/reopening; actual editable part meshes; 500-object browser case | Original provider-export provenance for optional asset acceptance remains unresolved; a downloaded/reprocessed candidate is not substituted as original evidence |
| Design #4 / reconciliation #34 | Approved measured tokens/fonts, shared gallery/states, focus/keyboard/recovery, desktop/tablet/phone checks; required feature artboards and final component sheet after prerequisites, kept private | Full-size private sheet PNG export is transparent; six complete inspected companion exports work. No claim that all 156 private pages received visual QA |
| Brief #6 | Seven authored discipline recordings, structured validation, dimensions/materials/constraints, source attribution, quantity/layout, owned references, interrupted-run CAS and idempotent confirmation | Live model/account availability, quality/latency/failure measurements and required provider permissions remain unverified |
| Provider register #8 | Primary-source records updated; explicit gates, separate provider/product accounting, no invented quote | Meshy product agreement, Zoo downstream use/data/rate, SAM model/host permissions and applicable account entitlements need owner confirmation; historical issue closure does not establish these permissions |
| Dress #9 | Per-object jobs/candidates/fit/budgets, retries/caps/output formats, ownership and unchanged measured boxes; corrected `/dress/jobs` route | No paid generation or live provider-quality claim |
| Takes #10 / command rail #11 | Immutable snapshots, branches/restore/compare, free validated operations, proposals/confirmation/cost-before-apply, per-command undo and history | Recorded model responses do not prove live model behavior |
| World #12 | Actual PLY/SPZ/SPLAT/KSPLAT/SOG loading, bounded header/point metadata, range streaming, upload cancel/retry, per-layer settings, two-layer lifecycle, shared resources/LOD targets and hidden-layer release | Actual World Labs output alignment/quality and physical-phone GPU budget remain unverified; provider retirement requires an owner migration decision |
| Dashboard #13 / queue #14 | Derived stages/filters/reviews/usage, truthful failures, scene job tree/detail/retry accounting and ownership | Fixture rows are not live generation results |
| Film #15 / stage #16 | Camera optics/frusta/LED coverage, shots/moves, seating/sightlines/fixtures/patch, drawings; preserved MVR mounting plus Beam alignment, identities/profiles and nested transforms | Receiving-application imports and manufacturer profile/photometric calibration are not established by parser success |
| Games #17 | Metrics/collision/walk/overlays/kit, per-object budgets and measured LOD readouts | Counts remain actual measurements; minimum topology may prevent strict halving. Working platform defaults are not platform-holder or phone hardware certification |
| Architecture/interior #18 | Plan/area/clearance/section/daylight previews, shared imperial boundaries, full-row catalogue preview/material/history and schedules | IFC furniture/generated geometry remains explicitly bounded proxy geometry, not generated BIM or compliance checking |
| Review #19 | Pinned take access, comments/decisions, owner isolation, reviewer sockets, authenticated lease expiry through hibernation, mobile recovery and immediate revocation | AR requires an actual compatible USDZ asset |
| Handoff #20 | Plans match queued files; private R2 downloads, honest target availability, no generation charges; independent format readers | Native unavailable formats and professional application imports remain unavailable/unverified. Worker peak-memory/long-duration hardware evidence is not invented |
| MCP #21 | Static-token configured-header clients, tools/schema consistency, scene operations/conflicts, costs, token revocation/rate isolation; truthful activity labels and fresh/polled link state; primary client documentation and supported 2025 server revisions recorded | OAuth discovery/current 2026 protocol and native remote connectors remain a separate engineering/integration follow-up. Token existence is not proof that a professional application is installed or connected |
| Image layout #22 / SAM #31 | Separate editable visual-only objects; host/adapter/GPU worker, masks/GLB/PLY/poses, signed job-scoped uploads, cancellation/timeouts, pinned dependencies and diagnostics; 37 CPU tests | Gated model permission, real GPU build/lock, reconstruction quality/VRAM/latency/utilization, owner-approved host deployment and price require the actual environment |
| Parts/materials #23 / segmentation #32 | Nested stable IDs, transforms/materials/visibility, actual part roots, isolate/explode, palette/history/export assignment, malformed/oversized GLB checks, atomic active-job claim and retries | Tripo API price is sourced; product quote awaits owner choice. Actual paid semantic quality and unavailable confidence are not fabricated. Part regeneration stays honestly disabled; Hunyuan remains ineligible |
| Build sheets #24 / #33 / custom CAD #41 | Template drawings/exploded views/cut lists/checks/STEP, plus strict custom rectangular parametric specs, explicit dimension grammar, deterministic cuts/repeats, owner preview/export and independent CAD read-back | General natural-language/curved modeling, scene/build-sheet integration and a future kernel/provider host require the recorded architecture/scope choice; no fabrication or structural certification |
| Experiential/exhibition #47 | Portable zone/route/POI/grid/sequence/equipment schemas, geometry/viewing methods, indicative sourced power and seven handoff files per fixture | Owner choice between compatible optional presets and new disciplines is pending; no breaking enum change or hidden activation. Integrated planning UI/persistence/package contributors are not claimed shipped |

## Reviewer socket lease correction

The renewed #2/#19 audit reproduced an expired-link gap: HTTP refused access
with 410, but already-open reviewer sockets could still exchange names and
camera presence. Reviewer sockets now carry the authenticated deadline in their
hibernation attachment: the earlier of the link expiry and signed password grant
expiry. An unprotected link without an expiry keeps its unlimited lease.

The scene's persisted alarm closes idle expired reviewers, then schedules the
next deadline. Incoming presence and outgoing broadcasts enforce the same lease
if an alarm is delayed. Owner sockets remain independent. Leaving, revocation
and scene deletion clear obsolete deadlines. Legacy attachments without lease
metadata require a fresh authenticated connection. No scene schema or D1
migration is introduced, and no provider or model is called. The review page
removes the viewport on refusal and displays the server's expiry/revocation
reason. Expired password access can be unlocked again by reopening the link.

Runtime regressions exercise actual D1/sockets, idle expiry after hibernation,
ordered deadlines, shorter link/grant lifetimes, current unlimited versus legacy
sockets and cleanup; a real Chromium case checks automatic viewport removal
without navigation. Local/CI exact-head results are recorded with the PR and
#2 issue report. These are access-control tests, not live-provider acceptance.
The implementation uses the documented [hibernation attachments](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
and [runtime alarm/eviction test helpers](https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/),
with the project's installed runtime and test integration retained.

## Complete-flow evidence

Five new Worker integration cases use authored brief recordings for stage, film,
architecture, interior and game. Each runs the real confirmation, scene edits,
read-back/revision log, take, anonymous review approval, template PDF/CSV/STEP,
all four handoff package plans/consumers/R2 downloads and other-owner refusals.
Each makes one injected recording call and creates zero generation jobs. These
complement actual Chromium workflows; they are not live LLM/provider evaluations.

The full Chromium suite exercises actual local D1/R2/Queues/WebSockets, source
geometry preservation in all five discipline UI flows, real compressed GLBs,
actual part geometry/materials, review/export recovery and all five splat formats.
The disposable Worker omits its AI binding and uses no provider secrets. Fresh
migrations are applied by the harness on every run, including segmentation's
active-claim index. Historical duplicate numeric prefixes are retained because
D1 records full migration filenames; renaming applied files could reapply them.

The following rows retain historical runs; the renewed snapshot above identifies
later heads and counts.

| Check | Recorded result |
| --- | --- |
| #74 CI | All seven jobs passed; 30 Chromium passed / two optional original-provider asset tests skipped (4.7 minutes) |
| #74 local complete Chromium | 30 passed / two optional skipped (1.9 minutes); prior six failures were registration 429s, resolved by legitimate fixture-session reuse, without changing production limits |
| #75 local patched dependencies | 622 Worker and 135 client tests, all TypeScript targets, three Node security smoke cases and production build passed |
| #75 local complete Chromium | 30 passed / two optional original-provider tests skipped (1.8 minutes) |
| Production dependency audit | 29 initial findings → 10 after compatible updates → zero after targeted patches; dated registry result, not an application-security guarantee |
| Full dependency audit follow-up | 14 development-tree findings after production cleanup → zero after compatible lock updates and scoped patches; preserves Worker test-pool API and runtimes |
| Independent formats | pymvr/pygdtf, ezdxf, ifcopenshell, usd-core and pygltflib: zero failures; five representative MVR rigs and injected orientation/unit regressions passed |
| Independent custom STEP | OpenCascade 7.9.3.1.1: eight valid B-reps, expected solid/face counts, analytic volume and mm bounds; repeated in Linux CI |
| Brief offline evaluation | Seven of seven authored recordings valid/dimension-consistent; zero live provider calls; live latency/failure rate remains unmeasured |
| Portable planning exports | 11 domain tests; 10 CSVs and two layouts opened independently with Python across 14 generated files |
| MCP activity browser | One actual local HTTP/WebSocket case passes at desktop, tablet and phone widths: free move/undo, matching scene data, activity refresh and revocation; native receiving applications remain unverified |
| World extra coverage | Seven resource tests and four Chromium cases passed; actual two-layer lifecycle and a clearly labelled 32 MB synthetic upload/range/admission stress fixture |

The 500-object case observed first-ready 1787 ms, 40 fps and 6,212 rendered
triangles on Apple M3 Pro / ANGLE Metal. The synthetic 32,000,000-byte / one-million
point scan upload-registration-range sequence took 757 ms and made zero splat
asset requests at the phone-emulated admission layout. These are single local
observations, not sustained benchmarks, peak-memory measurements, captured-world
quality tests or physical-phone GPU evidence.

## Reproduction and next owner actions

Use the lockfile and `npm ci`; run `npm run check`, `npm test`, `npm run build`,
`npm run test:e2e`, `npm audit` and the security smoke command in
[dependency-security.md](dependency-security.md). CI also runs the independent
export, MVR, custom CAD and SAM CPU/static-container checks. See
[custom CAD](custom-cad.md), [World](world-layer.md), [SAM performance](../gpu/sam3d/PERFORMANCE.md),
[planning proposal](experience-domains.md), [design completion](design-reconciliation.md),
[provider register](providers.md) and [MCP boundary](mcp.md).

Owner decisions already requested: the Tripo product quote and #47's product
structure. Further deployment choices concern World replacement, an authorized
GPU/model environment, future CAD host/scope and the applicable provider product
agreements. No elapsed wait is treated as approval. Original provider files,
physical phone tests and professional receiving applications need legitimate
inputs/environments. The roadmap must remain open for those exact criteria.
