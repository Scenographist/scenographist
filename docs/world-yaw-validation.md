# World yaw and ground-offset validation

This is a validation follow-up to #170, which implements #162. It reuses the
optional scene fields and the shared splat/collider transform without replacing
the merged World job, scan upload or placement paths. No migration is needed.

## Contract and evidence

`yaw` is optional, in degrees about scene +Y; an absent value reads as zero
without rewriting the scene. Both assets share the same metric scale, ground
translation, optional X-axis flip and yaw group. `groundOffset` is the editable
metric offset. `providerGroundOffset` is the independently retained baseline:
ordinary edits cannot replace it, and Align restores that baseline. Scans and
legacy scenes without a provider value do not offer Align. The two quarter-turn
buttons introduce no shortcut keys.

The focused checks exercise different boundaries:

| Check | Evidence | Limits |
| --- | --- | --- |
| `worker/test/world-placement.test.ts` | 10 tests: returned provider semantics saved through local D1/DO, immutable baseline across ordinary operations, takes restore, scan replacement, invalid values and legacy optional fields | Provider HTTP and generated assets are synthetic fixtures; no paid job |
| `world-renderer.test.ts` and `world-inspector.test.tsx` | 40 tests: real Three.js matrices and Raycaster hit the analytic collider/splat point at yaw 90°, scale 1.5 and offset −0.42 m for both flip states; legacy matrices unchanged; Align changes the user offset from 0.3 to −0.42 m without changing the baseline | Spark is mocked here; DOM actions are not a physical keyboard/AT or live-provider test |
| `tests/e2e/world-yaw.spec.ts` | Actual local R2 → Spark/GLB viewport: existing CC0 ten-Gaussian SPZ and authored cube collider, legacy params unchanged on opening, keyboard Enter/Tab/Shift+Tab/Escape, no Blockout shortcut while typing 180, quarter turn to 90, reload persistence and placement-fieldset axe checks | The −0.42 m value is a **user** offset on a scan, not invented provider provenance; no physical phone benchmark |
| `tests/e2e/world-validation.spec.ts` | Five existing Chromium regressions: multiple layers and scene switching, streaming/Range, cancellation/retry, all five supported real-file formats, hiding aborts a transfer | Local storage and fixture files; synthetic 32 MB transfer and phone-size admission checks are not production networking or physical-phone GPU measurements |

The new browser check attaches a synthetic-scene screenshot and scalar scope
metadata locally. Its observed renderer was Chromium WebGL 2 with ANGLE
SwiftShader. Do not interpret its frame rate as hardware performance evidence.
Tests disable live Workers AI; the browser launcher removes the AI binding.

Run from the repository with its supported Node version:

```sh
npm run test:worker -- worker/test/world-placement.test.ts
npm run test:client -- client/src/components/studio/world-renderer.test.ts client/src/components/studio/world-inspector.test.tsx
npm run test:e2e -- tests/e2e/world-yaw.spec.ts tests/e2e/world-validation.spec.ts
npm run check
npm test
```

## Forward port to main and take restore (S05, 9 December)

#202 merged into `feat/world-yaw` at `fc5bd9d` after #170 had already merged that branch into main. So this document and `tests/e2e/world-yaw.spec.ts` were not on main until they were cherry-picked unchanged from `b0e3864`. The `worker/test/setup.ts` guard from that commit was already on main.

On main at `9c3e38b`, after the Studio changes in #251 and #252:
- **This browser case:** passes locally (Chromium, local R2, Spark, the CC0 ten-Gaussian SPZ and an authored cube collider, 32 s).
- **Take restore:** `worker/test/world-placement.test.ts` adds a check that a take restores a scan's user placement exactly: metric scale 1.5, ground −0.42 m, yaw 90° and a clip box, after the user changed all of them and flipped the convention. It runs for `flipY` false and true, and compares against a hand-computed frame. It also checks that a scan gains no provider baseline. The provider baseline's take restore was already covered.

## Separate outstanding #12 gates

1. **Actual-provider alignment:** use a legitimately accessible, permitted World
   API SPZ with its matching collider and semantics metadata, or an expressly
   authorized generation. Verify metric dimensions, ground, orientation and the
   90° correspondence using those matching files. Fixtures do not satisfy this.
   No generation or account provisioning was performed for this follow-up.
2. **Real-phone performance:** measure sustained camera-motion FPS, decoder
   readiness and memory where measurable on named physical devices with
   representative captured worlds. Desktop viewport emulation and software
   rendering do not satisfy this gate. Point budgets remain provisional.
3. **Owner replacement/retention decision:** the official retirement notice says
   API service ends 8 January 2027; purchases and auto-refill ended 8 December
   2026. Direct asset links remain until 28 February 2027. Atlas has separate
   accounts and API keys; compatibility is not established. The owner must
   decide retention and whether to authorize research/integration of a
   replacement. This follow-up neither changes provider approval nor assumes
   a replacement adapter, pricing, credentials or available credits.

Primary sources checked 9 December 2026:
[World Labs metric/ground rendering convention](https://docs.worldlabs.ai/api/rendering-spz),
[World Labs retirement and asset-retention notice](https://docs.worldlabs.ai/discontinuation).

Other existing trackers remain separate: deployed account-plan upload limits
need deployment evidence; raw splat export placement metadata is coordinated
under #148 after #168. Deleting and re-adding a World in separate transactions
does not preserve its removed provider baseline; restoring a take does. These
limits are not hidden by the yaw fixtures. Leave #12 open and leave merging,
deployment, provider calls and first-party account choices to the owner.

## World job and asset lifecycle (#12)

`worker/test/world-lifecycle.test.ts` runs a World job against synthetic World API and CDN doubles and local R2. It makes no provider call, upload or hardware claim.

| Case | Job row | Node `state` and keys | R2 under the job folder |
| --- | --- | --- | --- |
| Splat only (no collider or mesh URL) | `succeeded`, `output_keys` = `[splat]` | `succeeded`; `colliderKey` and `meshKey` are `null`, and the inspector says "This world has no collider mesh." | `splat.spz` only |
| Full result | `succeeded`, `[splat, collider, mesh]` | all three keys are set | after a fresh scene read, every key serves the provider bytes byte-for-byte; the splat also serves a 206 range |
| Collider transfer cut off (Content-Length longer than the body) | `failed`, "Could not store the generated files", `output_keys` = `[]`, `r2_key` `null` | `failed`; no key is set | the splat copied before the failure **stays in R2**, but no row or node names it. That is a storage leak, not a ready report. |
| Repeated completion (second alarm or redelivered queue message) | unchanged | unchanged, with no new scene revision | unchanged; no second provider call |
| Retry after failure (From blockout, Final) | the old row stays `failed` with `superseded_by`; the new row has `retry_of`, the same quality and `cost_credits` (124), and an identical `request_json`; a second retry returns 409 | only the retry's keys become ready | the failed job's folder stays empty |

- **Layout:** retry resends the layout recorded at request time ("Terrace deck (platform) at 0, 0.5, 2; 8 × 4 × 1."), even after the box has moved.
- **Provenance:** every state stays "visual only". `world-inspector.test.tsx` already shows the baked-lighting note in every state.
