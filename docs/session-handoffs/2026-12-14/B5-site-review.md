# S08 B5 continuous site-visit review follow-up

15 December2026, Europe/Istanbul. Current-main base
`ee0df54eede22c6002bbd7333583b1963b7321ab`; isolated
`s08/b5-158-site-visit-review`, code head
`22d4eab446f7bc2d834197918702418c12ed8e37`. This supplements all20 task
statuses in B5.md, particularly tasks8–14 and17. Canonical remote/default
verified; latest158 comments and D8–D11 decisions read; no active overlapping
PR. Reuses the merged photo/markup/task/Field/review implementation.

## Verified behavior

The existing continuous chain stopped at task creation and had no landscape
case. It now runs at320×568,390×844,768×1024,834×1112 and844×390 and continues
through free scene authoring, saving a take, sharing, later live-scene editing,
anonymous review and review reload. Each case uses the same actual project,
retains the original photo and flattened markup as project files, creates and
reopens the project-labelled task, verifies the scene belongs to that project,
and compares the public review response with the saved snapshot and take ID.
The later acknowledged edit has a newer revision but never alters the reviewed
snapshot. Each review has zero axe violations for WCAG2A/AA,2.1AA,2.2AA tags.

This does not add photo/markup/take attachment fields or task idempotency.
D10 remains projectId-only; D11 remains unapproved. It does not fabricate a
photo-to-3D relationship or attach project files to a take manifest. The user's
explicit project choice starts a free empty scene and authors a volume with
existing controls, without any model call.

The longer chain reproduced an actual short full-Studio defect at320×568:
wrapped chrome collapsed the workspace and the Console dock intercepted a
normal click on Volume. The mobile full-Studio workspace now has a320px
minimum and its containing Studio region scrolls. This keeps drawing controls
reachable through ordinary clicks, without forced activation or changed
timeouts. Opt-in Field layout remains separate; full desktop layout is unchanged.
The same ordinary click now succeeds at all five sizes.

## Exact checks

- Focused five-size chain:5PASS1.4min after the layout fix and fixture correction.
- `SCENOGRAPHIST_E2E_PORT=6042 npm run test:e2e -- tests/e2e/site-visit-handoff.spec.ts tests/e2e/field-studio.spec.ts tests/e2e/keyboard-brief-to-review.spec.ts tests/e2e/studio-a11y.spec.ts --output=/private/tmp/s08-b5-review-full-output`:43PASS7.8min on the rebased code head. This includes original320/390 markup, interrupted uploads, retries, task fields, Field60%-height/rotation/inert/focus/measurement, reduced-motion keyboard/touch brief→review, forced-WebGL editing and synchronized outliner checks.
- `npm run test:client`:1044PASS/110files46.64s,exit0.
- `npm run check`:all four TypeScript targets PASS.
- Browser runs build the actual client and use disposable local Worker/D1/R2.
  Chromium159.0.8154.6/SwiftShader, Node22.23.4/macOS arm64. Software/emulation
  only; no real OS keyboard, permission, camera, radio, stylus or spoken AT.
- `git diff --check`:PASS. Published-head ordinary CI must still be observed.

The first extended test used getByLabel for the nested native Project select;
it now uses its actual accessible combobox role/name. Another initial run
shared one fixture owner's API budget across the longer phone chains and
showed an empty task reload. Each size now uses its own normally paced owner,
and an explicit successful API read must contain the task before reopening.
No limiter, ownership check or task behavior was weakened. An interrupted
build run produced no test result and is not passing evidence.

## Remaining acceptance and rollback

Task2–5 private native Design access/per-state owner signoff remains pending;
existing public115-state contract/earlier candidate inventory is preserved.
Real permission dialogs, software keyboards, OS backgrounding/reconnect,
VoiceOver/TalkBack/pen/one-hand reach remain147/157 equipment/operator rows.
No human designer study was run:0/5 remains explicit. No private link/image
is present here, and no design state is signed off by software tests.

The separate device-software delivery538 is now owner-merged at66439b0, with
all28 exact-head checks green, including device-software and ci-gate:
https://github.com/Scenographist/scenographist/actions/runs/49546696622 . It
does not satisfy physical release acceptance. S08 did not perform that merge.

Rollback removes the mobile minimum-height/scroll correction and this added
regression slice without changing scene/task/storage schemas or saved assets.
No migration, provider call, production action or merge was performed.
