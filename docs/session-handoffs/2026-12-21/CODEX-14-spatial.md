# CODEX-14 spatial verification, 21 December 2026

Reference main `b0e4b44840a9d7805c7d242fe53fa99ffddad7dd`. Tests use synthetic authored geometry and local Worker emulation.

| Issue | Verified on the reference source and branch |
| --- | --- |
| #493 | The merged opening-schedule oracle compares all 17 columns and rejects wrong X, wrong width, duplicates, missing rows and permutations. The frozen A/B/A architecture tests passed on main. The independent receipt in [#691](https://github.com/Scenographist/scenographist/pull/691) remains with CODEX-04. |
| #494 | [The owner's recorded decision](https://github.com/Scenographist/scenographist/issues/494#issuecomment-7873982793) treats exactly 1 mm of excess as inside after rounding to whole nanometres. Merged #667 passed the 3,280-placement replay and the one-nanometre-above check. This work preserves that product rule. |
| #496 | The existing independent checker passed 53 outputs, including seven ordered routes and 43 joined equipment rows. All 30 specified route/width/equipment/distance mutations were rejected. The combined A/V and Experience mutation suite rejected 146 original and 433 additional mutated copies. |
| #557 | The authored frame/aperture take adapter compares both faces of the world-space aperture. The analytic frame changed from 0.300 to 0.270 m³. Both on-axis visits kept 15/15 samples and the offset result changed 12/15 to 15/15. A temporary barrier and a bounded unknown occluder are reported independently. Moving the barrier triggered separate visitor-route and caption-approach geometry checks. |
| #558 | A manual source-bound similarity transform fits two controls and checks an independent off-baseline observation against a declared tolerance. The analytic fixture recovered two metres per plan unit plus a quarter-turn and translation. Exact tolerance passed and the adjacent excess failed. The original source stayed eligible after replacement while its measurements could not be reused against the new source. |

The #557 sample set is `scn-r4-two-visits-15`. The three changed points are at X = 1.6 m and Y = 0.5, 1.0, 1.5 m with Z = 2 m. At the back face the offset ray reaches X = 1.06375 m, outside the 2.00 m opening and inside the 2.20 m opening. The report identifies the compared take, scene revision, first intersected geometry and uncertainty. A sample does not establish full-audience visibility.

The optional #558 scene setting stores the survey date, exact capture digest and revision, observations and purpose. Fit residuals and measurement eligibility are recomputed from those observations. A measured region must identify an observation in its supplied outline. Inferred, unobserved, overlapping unknown, or stale capture regions produce no eligible dimension. Visual acceptance is independent of geometric eligibility. The optional setting leaves legacy scenes readable. A local Worker test confirms the original observations remain readable in an owner-authorized frozen take after source replacement and are refused to another owner.

Local commands

```sh
npm run check
npx vitest run worker/test/sightline-comparison.test.ts worker/test/venue-calibration.test.ts worker/test/arch-opening-fit.test.ts worker/test/arch-sheets-takes.test.ts
node --import tsx script/evaluate-experience-geometry.ts /tmp/sceno-14-geometry
python3 scripts/check-experience-geometry.py /tmp/sceno-14-geometry --self-test
node --import tsx script/evaluate-av-inspector.ts > /tmp/sceno-14-geometry/av-inspector.json
python3 -I scripts/test_experience_checkers.py /tmp/sceno-14-geometry
```

Private design review, dedicated Studio sightline and field calibration views, receiver use, and real venue surveys remain outside this local engine qualification. The calibration requires explicitly supplied observations. It does not estimate a camera pose or verify the physical survey.
