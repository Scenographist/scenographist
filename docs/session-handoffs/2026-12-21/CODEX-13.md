# CODEX-13 QA qualification, 21 December 2026

Reference main `b0e4b44840a9d7805c7d242fe53fa99ffddad7dd`. Local runs used generated fixtures on macOS 26.5.2 arm64. Browser and device tests ran against disposable local services. The receiver patch is [PR #733](https://github.com/Scenographist/scenographist/pull/733), head `c830ebea0040dcda4a78837142b0e091d11d47c7`.

| Issue | Verified | Pending |
| --- | --- | --- |
| #147 | Chromium software device checks include the venue and heavy-asset fixtures, DOM accessible names and emulated touch. Ten Chromium brief-to-review and Studio accessibility cases passed, including axe at 390 px, reduced motion, and editing through forced WebGL loss. | Named physical desktop, phone and tablet, on-device input timing, and actual assistive-technology observations. Use the [operator packet](../../devices/operator-packet.md). |
| #148 | Actual Godot, Blender and BlenderDMX imports with the findings below. | Vectorworks Spotlight, grandMA3, Capture, Depence, Bonsai, Unreal and Unity were unavailable in this run. |
| #475 | The [merged schedule](https://github.com/Scenographist/scenographist/pull/529) pins Godot and Blender/GDTF. Local receiver runs passed the frozen data checks. The MVR readback check rejected a 10 mm perturbation on each of 15 distinct flat fixtures. A missing Godot executable expressly reported unavailable and returned 2. | GitHub listed no completed or pending runs of the scheduled workflow when queried. The first hosted scheduled execution is pending. |
| #476 | All 12 cases passed on Playwright 1.65.2 (four each in Chromium 159.0.8154.6, Firefox 159.0, and WebKit 27.2). The allowlist excludes all Chromium-only protocol specs. | Hosted smoke scheduling depends on runner budget #468. |
| #477 | Four fixed macOS snapshots and a 500-object advisory budget passed. Every snapshot rejected its one-pixel negative control. | Results cover the named reference environment and fixed fixture. |
| #478 | Six software device cases passed in 10.2 minutes. Inventory reconciliation found 376 cases, 370 ordinary and six packet, with no duplicate, missing, or moved settings. Three release-gate refusals passed, including an absent listening record. | Authorized equipment and signed physical A/V or device evidence for release eligibility. |
| #479 | The locked CPython 3.11 CPU suite passed 37 cases and the install script passed syntax validation. GitHub's static container and CPU jobs passed on #733. | An authorized pinned-image GPU run for resource limits, cancellation, missing-device behavior, driver compatibility, cleanup and one settlement. No CUDA, weights, provider job, or GPU reconstruction ran locally. |
| #482 | Actual Blender imported both GLBs, keeping nine visible and five collider meshes. The six-reference-row synthetic suite and the original altered inputs passed their expectations. | #733 review. |

## Receiver results

- Godot `4.7.2.stable.official.ed1daf0bf` imported the contract, walk and LOD packages. It read both separate LOD files and the two render instance transforms. Eight walkthrough checks and 14 mutation controls passed. The hosted door stayed blocked, and automatic LOD binding was outside this import check. The run used the Godot binary with SHA-256 `c7cccbf8fb143e34e02fd6521e09be2c2b974f0d5db080b19071c9c570718ccf`.
- Blender `5.3.1` build `6dba84d904e6` read the reference scene GLB, collision GLB and USDA with 9, 5 and 9 comparisons respectively. It read both colliders in the compound-rotated ramp fixture. Worst reported world-space corner error was 1 µm. Mutating the real ramp readback to lose a face, use the wrong identity key, carry conflicting IDs or move 10 mm was rejected. The ramp GLB SHA-256 is `8403c15c144fcb193748957fdac8c2480e8911dbd3df01876fa57cf0341103a5`. The [hosted Blender job](https://github.com/Scenographist/scenographist/actions/runs/50714124041/job/156491277378) and [artifact readback](https://github.com/Scenographist/scenographist/actions/runs/50714124041/job/156491982178) passed on #733, including the Blender 4.0.2 entries.
- BlenderDMX `2.3.2` commit `0928495a92a33ff1c4c2a4036d90f0c84669d3e8` ran with Blender `5.3.1` and pygdtf `1.4.5`. Fourteen archives, 46 mode checks and 18 identity checks passed. Flat placement matched 15/15. Nested placement, orientation and beam aim mismatched 15/15. Flat mounting orientation mismatched 11/15. An intentionally unknown GDTF mode fell back silently. These checks did not send DMX output.
- Reproduction uses `scripts/receiving/run_godot.sh`, `run_blenderdmx.sh`, `run_gdtf_modes.sh`, and the compound-ramp command in the [receiving guide](../../receiving-tools.md).

## Advisory browser observations

Recorded on headless Chromium `159.0.8154.6`, Playwright `1.65.2`, Mac15,7 arm64. At zero tolerance the one-pixel controls differed by 628 pixels in the field sheet, 304 in the review controls, 635 in the revoked-review screen and 730 in narrow help.

The fixed 500-object budget passed three repeats. Fixture ID digest `c6069a2822ae783917262a8fa93034fe78744cc0bbdbd736c08d70da765c5fb7`.

| Phase | Observed transfer | Observed frame p95 | Observed renderer JS heap |
| --- | ---: | ---: | ---: |
| Cold | 1,114,818–1,119,620 B | 16.7 ms | 51,569,880–62,699,184 B |
| Warm | 22,116–22,127 B | 16.7–33.4 ms | 90,800,868–99,269,840 B |
| Deliberate delay | | 100.1–116.7 ms against a 67 ms limit | |

The six-device-case result is software evidence. The raw device packet stays in local temporary storage because its fixtures can contain disposable credentials. See the [CI runbook](../../ci.md) for the portable, visual, budget and device commands.
