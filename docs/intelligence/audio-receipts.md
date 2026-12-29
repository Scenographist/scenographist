# Audio timing and gain receipts (SCENO-INT-12, #592)

A receipt that checks the product audio maths in `shared/sound/` against an independent reference, at explicit sample rates and with tolerances fixed in advance. It is fixture evidence from a software run, not a listening test.

## Run

```bash
node --import tsx --test scripts/intelligence/domain/audio/*.test.ts
node --import tsx scripts/intelligence/domain/audio/receipt.ts --out test-results/audio-receipt.json
```

The second command exits 1 if any case fails. It records `git rev-parse HEAD` and lists any subject or checker file that differs from that revision in `dirtyFiles`.

## Two levels of check

`validate.mjs` checks that a receipt is well formed and agrees with itself. That is not
evidence: a receipt with one invented case that agrees with itself also passes. To use a
receipt as evidence, replay it from a clean checkout of the commit you trust:

```bash
node --import tsx scripts/intelligence/domain/audio/receipt.ts --verify test-results/audio-receipt.json --sha <trusted commit>
```

This rebuilds the receipt and refuses any difference in the cases, inputs, expected and
actual values, file digests or not-run list. It also refuses a missing or different
commit, uncommitted changes and a failing verdict. Floating-point values may differ by
1e-12 between machines. A match shows that the receipt describes this source, not who
made it: signing belongs to #584 and #586.

## Files

| File | Role |
|---|---|
| `scripts/intelligence/domain/audio/reference.mjs` | Independent reference. It imports nothing, and a test checks this. Where it shares a formula with the product, it reaches the result another way, for example quotient and remainder instead of one large multiply. |
| `scripts/intelligence/domain/audio/tolerances.mjs` | Pinned tolerance per quantity (`audio-tolerances/2`) and the closed unit list. |
| `scripts/intelligence/domain/audio/receipt.ts` | Runs the product functions on the cases and builds the `scenographist.audio-timing/1` payload. The product is passed in, so tests can substitute wrong versions. |
| `scripts/intelligence/domain/audio/validate.mjs` | Closed check of a receipt. It recomputes every verdict, the summary and the overall verdict. |
| `scripts/intelligence/domain/audio/audio.test.ts` | Positive, adversarial-product and tampered-receipt tests. |

## What is checked

| Area | Product code | Cases | Tolerance |
|---|---|---|---|
| Tick to sample | `timing.tickToSample` | Flick base (705,600,000 per s) and the #387 fixture base (240,000 per s) at 44.1, 48 and 96 kHz. Inputs: 0, 1 tick, either side of one second, odd fractions, one hour. Also one tick per rate near the top of the range where a float64 multiply is off by one sample. | exact |
| Sample to tick | `timing.sampleToTick` | Ceiling: the first tick at or after the sample | exact |
| Tick to frame | `timing.tickToFrame` | 24000/1001 and 25 fps, either side of a frame boundary | exact |
| Buffer offset, late decode | `timing.bufferOffset`, `lateDecodeStart` | Playhead before, inside and after a one-second stem. A case that crosses a sample boundary catches offsets computed from rounded durations. | exact |
| Gain ramps | `mix.planRamp`, `rampValue` | Values at start, quarter, middle and end. The 10 ms minimum length, including a zero-length request. Refusal of a negative gain. | 1e-12 |
| Envelopes | `mix.sampleEnvelope` | Held before and after, exact at breakpoints, linear between | 1e-12 |
| dB | `listener.dbToGain` | 0, ±6, ±20, −40 and −96 dB; anchors of 20 dB = 10 and −20 dB = 0.1 | 1e-12 |
| Distance gain | `listener.distanceGain` | Inside the reference distance, 2 m = 0.5, 4 m = 0.25, clamp at 50 m = 0.02, rolloff 2 at 2 m = 1/3 | 1e-12 |
| Pan | `listener.equalPowerPan`, `spatialise` | Left² + right² = 1. Hard left, hard right, centre at √½, out-of-range input clamped, NaN centred. Source left, right, ahead, behind, above, at 45° and at the listener, in a Y-up right-handed frame looking along −Z. | 1e-12 |
| Offline render | `offline.renderOffline` | Impulses from a cue between samples. Onset sample, count of non-zero samples, left and right amplitudes at −6 dB. The listener moves mid-block, so control must be block-held (k-rate, 128 samples), and one impulse in the next block is heard from the new place. | onset exact; amplitude 1e-6 (float32) |
| Known signal | `offline.renderOffline` | A 1 kHz cosine delayed 137 samples. Phase and amplitude of both channels, by correlation over 90 whole cycles, at each sample rate. | 1e-6 rad; 1e-6 |

Hand-stated anchors check the reference itself, not only its agreement with the product. Examples: 14,700 flicks is one sample at 48 kHz, 16,000 flicks is one sample at 44.1 kHz, and 29,429,400 flicks is one frame at 23.976 fps.

Each case's `inputs` hold everything its expected value depends on: tick base, ramp,
envelope points, distance model, listener, and the render and signal settings. The
receipt can therefore be recomputed without this source. Two recalculations in
Python share no code with either side. The first gave all 279 values the receipt then
had. The second, at 285, gave the 284 numeric ones within their tolerances; the other
is a refusal. `scripts/intelligence/domain/oracles/recompute.py` now does this in CI for
all 285, reading nothing but the receipt.

## Adversarial fixtures

Wrong implementations that must fail a named case:
- a float64 or rounded tick-to-sample
- a floor sample-to-tick
- a rounded frame index
- an offset computed from a rounded duration
- a ramp without the minimum length
- a stepped envelope
- a 10·log₁₀ dB law
- inverse-square distance
- no far clamp
- a linear pan law
- swapped channels
- a render one sample late
- per-sample instead of block-held control
- a late decode that restarts at the cue
- inverted polarity
- a function that throws or returns NaN

The last two are recorded as failures, not crashes.

Tampered receipts that the closed check must refuse:
- a flipped or false verdict
- a loosened tolerance
- a non-integer sample
- an unknown or missing field
- a duplicate ID
- an inflated summary
- an overall pass over a failure
- a physical device class
- a dropped not-run area
- a dependent reference
- a bad digest or a path that escapes the repository
- an unknown quantity
- an undeclared or unsupported sample rate
- a short revision
- a non-finite input

## Not run, and why

Every receipt lists these areas under `notRun`, and the check refuses a receipt that omits one:
- **browser-audio:** no Web Audio context. Preview scheduling is not measured.
- **headphone-or-speaker:** software device only (`deviceClass: software`).
- **room-acoustics:** the product declares room acoustics unmeasured (`ROOM_ACOUSTICS`).
- **filter:** no filter, EQ or convolution exists in `shared/sound` or the client audio path at this revision. The issue asks for filter fixtures; there is nothing to compare until a filter exists. The reference biquad response is checked under #620 ([audio-interop-oracles.md](audio-interop-oracles.md)), against the textbook curve and not a product filter.

## Shared envelope

CI replays the receipt, then writes it as two `audio.timing-gain` records of the shared schema ([domain-envelopes.md](domain-envelopes.md), #583).

## Failure handling and rollback

- A failing case is a valid receipt with `verdict: fail`. The command exits 1. Nothing is retried or loosened.
- A product function that throws, or returns a non-finite number, is recorded as text in `actual` and fails.
- Rollback: revert the PR. The only shared file touched is one added line in `.github/workflows/ci.yml`. No product code, gate or existing test changes.

## Limits

- The reference is independent code, not an independent implementation of Web Audio. It shares the stated specification with the product (floor sample positions, inverse distance law, equal-power pan, block-held control), so a wrong specification would pass both. That happened once: until 27 December 2026 both took the pan of a source from the sine of its angle, where Web Audio uses the angle itself. A render in Chromium showed it (`tests/e2e/browser-scatter.spec.ts`), and both now follow Web Audio.
- The reference accepts only non-negative ticks and samples, and only unit, perpendicular listener axes. It refuses anything else.
- Tolerances for float64 closed forms (1e-12) are far tighter than audibility. They detect a formula change, not a perceptual difference.
- No production data, secrets, devices, deployment or spending.
