# S08 B4 native gain-ramp correction

15 December2026, Europe/Istanbul. Isolated`s08/b4-387-browser-ramps`, current
main base`ee0df54eede22c6002bbd7333583b1963b7321ab`; verified code head
`05df6ace7b09dbfb074189f8b00e57230651de58` (gain correction commit
`c6d33b57f7ab37eb5649067541c0c94f31bd2762`). Read latest150/387/417 comments,
refreshed main/PRs, reused merged536/537; no active audio overlap. This
supplements B4.md's all20 task rows, specifically tasks10–12. C1 release
admission and score-v2 production adoption remain separate prerequisites.

## Reproduced defect and change

The unchanged production `ramp` scheduled from→target over10ms, then assigned
`AudioParam.value=target`. Native browser output reproduced a gain of1 at the
first sample, where the fade's scheduled gain must be0. The added test failed
with absolute mismatch1 against its unchanged1e-6 tolerance. That assignment
inserts an immediate automation event at currentTime, replacing the fade start;
see the primary [Web Audio value attribute definition](https://www.w3.org/TR/webaudio-1.0/#dom-audioparam-value).

The fix removes that assignment and keeps each parameter's scheduled ramp in a
WeakMap. Rapid reversal computes the gain at the absolute context time using
the existing pure rampValue helper, then cancels/reanchors the next ramp at that
value. It does not jump from a previous target or a stale render-quantum value.
Existing mute/solo rules and all prior assertions are preserved. No fake audio
implementation was changed to make the production result pass.

The actual native OfflineAudioContext fixture uses a continuous synthetic
signal, production WAV digest resolution, the unchanged point/panner/monitor
graph and a genuine trusted button event. Native suspension occurs at samples
1920,2048,3200 of a48kHz stream; no fake AudioParam or PCM renderer is used.
Only resume/close are adapted for offline rendering, as in merged537.

Observed result: initial gains0/.25/.5/1 at frames0/120/240/480; mute begins at
1920 from1; reversal at2048 starts at0.7333333445724931, reaches1 at2528 and
never jumps. Maximum output sample delta0.0007365942001342773, constrained to
1/480+1e-6 of steady amplitude. Unknown solo IDs preserve the mix; double
disposal is safe. Gain tolerance remains1e-6. Own synthetic WAV SHA
e8c8b7bfbd78d47507f47e1b57e888a4b3bd0c02638e31ba5ee7ea434a2315cb.
Exact browser receipt: docs/sound/2026-12-15-browser-gain-ramps.json.

## Native source scheduling

A second fixture binds the unchanged production TakeScheduler to actual native
AudioBufferSourceNodes and OfflineAudioContext.currentTime. The VoiceSink and
buffers are explicit synthetic ports, not an application/C1 admission adapter.
At both48000 and historical705600000 ticks/sec it independently renders exactly
five impulses at samples2400,12000,53936,69600,84000. Pause holds sample24064
through5001.5ms actual wall time and through the subsequent native context
advance to48000. Sustained sources resume/seek with offsets24064,48000,4800.
A one-shot queued at59936 is stopped at57600 before its start and never appears
in PCM; a backward seek rearms the later first-hit exactly once. Duplicate Play
schedules no extra source. Onset/offset/drift tolerance is0samples, and both
time bases produce identical PCM impulse positions. This verifies the port's
native source semantics, not stored score-v2/UI/released-take integration or
realtime hardware backgrounding. Receipt: docs/sound/2026-12-15-browser-scheduler.json.

## Verification

- Baseline `SCENOGRAPHIST_E2E_PORT=6046 npm run test:e2e -- tests/e2e/browser-audio-ramps.spec.ts --trace off --output=/private/tmp/s08-b4-browser-ramp-output`:1FAIL1.0s, initial-ramp gain mismatch1, before changing production code.
- First fixed native ramp + unchanged numeric-onset test:2PASS47.2s. The command included a nonexistent rehearsal filename, so no rehearsal result is attributed to that run.
- Final `SCENOGRAPHIST_E2E_PORT=6046 npm run test:e2e -- tests/e2e/browser-audio-ramps.spec.ts tests/e2e/browser-audio-numeric.spec.ts tests/e2e/rehearsal-dock.spec.ts --trace off --output=/private/tmp/s08-b4-browser-ramp-output`:3PASS31.3s. Includes actual local D1/R2 rehearsal cue save/reload and all original48000-sample onset,1m/2m attenuation, alignment, mute/solo/listener-turn assertions.
- Final combined `SCENOGRAPHIST_E2E_PORT=6046 npm run test:e2e -- tests/e2e/browser-audio-ramps.spec.ts tests/e2e/browser-audio-numeric.spec.ts tests/e2e/browser-audio-scheduler.spec.ts tests/e2e/rehearsal-dock.spec.ts --trace off --output=/private/tmp/s08-b4-native-audio-final-output`:4PASS34.0s; no timeout or assertion changed. The standalone scheduler initially passed1case38.5s including build.
- Strict existing browser report diagnostics:PASS, no missing/skipped/flaky/error results.
- `npm run test:client -- client/src/test/sound client/src/components/rehearsal client/src/components/xr client/src/lib/xr-take.test.ts --maxWorkers=2`:166PASS/17files9.42s, including an added rapid-reversal test; prior assertions unchanged.
- `npm run check`:all four TypeScript targets PASS.
- `npm run test:client -- --maxWorkers=1`:1045PASS/110files146.71s,exit0. An earlier full two-worker run had1044PASS/one failure at the unchanged Operations navigation assertion. Its64 tests pass unchanged both on main's client sources in the separate native-STEP worktree(11.53s) and this audio branch(13.63s). No admin source, assertion or timeout was modified. Its test file SHA is7c812919da62d53ac121f957218ec29cff324a0c41f8f7a199b434d50788a8a0 on both. Exact published-head CI is still required; a repeat failure must be investigated, not waived.
- `git diff --check`:PASS.

Environment: Chromium159.0.8154.6/Playwright1.65.2/Node22.23.4/macOS arm64.
Hardware acceptance:false, listening:false; this renders offline and does not
play through speakers/headphones. No device/room/acoustic acceptance follows.

## Remaining gates and rollback

C1 must admit the real immutable native take and project-owned released-audio
version/digest/rights/sample metadata before joined production score/audio
acceptance. The explicit48000 clock port is merged536; historical stored/UI
score-v1 remains unchanged. No #417 experiment is activated: its required
real-listening and frozen S1/T1 gates are not met. Device/VR/AR/listening rows
stay with the operator and147/157. No private asset, provider/model call,
migration, live schema change, production setting or merge occurred.

Rollback removes the WeakMap automation correction and its regression slice;
stored scores/assets and monitor settings are unchanged. Corrected behavior is
continuous gain automation; no unsupported physical or acoustic claim is added.

All20 B4 statuses remain in B4.md, updated by this receipt and B4-audio.md.
Tasks3–6 have versioned pure/port arithmetic proof; tasks10–12 now have actual
native-browser ramp, source offset/cancellation and unavailable-audio proof.
Tasks2/7–9 still need C1's real admission/manifest and explicit stored/UI v2
integration. Tasks13–14 remain behind actual listening; tasks15–19 retain
software/double evidence only until named hardware/operator runs. Task20 is
this durable handoff plus the exact published source/CI issue update. A blocked
cross-chat coordination message was not sent: automatic approval review requires
explicit thread-specific user permission. The existing374 issue handoff remains
the public contract request; no alternate sending mechanism was attempted.
