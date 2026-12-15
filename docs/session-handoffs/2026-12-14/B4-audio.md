# S08 B4 browser audio increment

Prepared15 December2026 Europe/Istanbul. Branch`s08/b4-387-browser-audio`,
base`5e6d4f6040e6ee1a97a9e000dfa8e22a78e032ca`; canonical remote/default
verified. Reuses unchanged main sound helpers and original rehearsal browser
case. Independent of unmerged #536:does not copy its v2 score implementation.
No overlapping sound PR exists. No migration, dependency, production module,
shared shell or assertion/timeout/tolerance changed.

Task11's actual-browser numeric gap is verified using native OfflineAudioContext:
eight renders, exact onset/offset48000,1m/2m RMS ratio.5,1e-6 gain tolerance,
two-source alignment/distinct placement/independent mute/solo/listener turn,
real stem digest reader, safe disposal, missing/rejected/blocked states.
Existing rehearsal save/reopen also passes, through real local D1/R2.

Exact check:
`SCENOGRAPHIST_E2E_PORT=6036 npm run test:e2e -- tests/e2e/browser-audio-numeric.spec.ts tests/e2e/rehearsal-dock.spec.ts`:2pass45.6s.
`npm run check`:all four TypeScript targets pass after the final helper changes.
Initial fixture type errors (missing kind and full listener basis) were fixed
using the actual production listener helper before the final complete run.
No production defect is inferred from those test-construction errors.
`git diff --check`:pass. Node22.23.4/Playwright1.65.2/Chromium159.0.8154.6,
macOSarm64. Full numeric receipt:docs/sound/2026-12-15-browser-audio.json.

Remaining B4 tasks are not erased by this receipt:actual C1 released-audio and
frozen take authority; version2 production clock adoption; browser scheduler
crossfade/seek/pause measurement; real listening, headset and AR acceptance.
The #417 gate stays unmet. Main's pure/device-double checks are not hardware
proof. USB class inventory found no recognized phone/tablet/headset; wireless
and remote devices were not surveyed. No audio was played to a device.

Rollback removes this additive test/fixture/receipt/docs. Ordinary exact-head
CI must be inspected after the ordinary push. AccountA/C handoffs stay separate,
and owner retains merges/deployment/paid services. The full20-task B4 ledger
is carried in #536; this is its actual-browser numeric supplement.
