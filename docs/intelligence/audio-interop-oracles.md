# Audio, temporal and spatial interoperability oracles (SCENO-INT-40, #620)

This page covers the audio-side part of #620. glTF, USD, IFC and MVR conformance waits on
#590, #591, #593 and the #583 envelope, and every receipt lists it as not run.

```bash
node --import tsx --test scripts/intelligence/domain/oracles/audio-interop/*.test.ts
node --import tsx scripts/intelligence/domain/oracles/audio-interop/oracle.ts --out audio-interop-oracle.json
```

The receipt is `scenographist.audio-interop-oracle/1`, with domain `oracle-audio`,
device class `software` and evidence kind `fixture`. `validate.mjs` checks it
closed and recomputes every verdict. Tolerances are fixed in `tolerances.mjs`
(`audio-interop-tolerances/1`) before comparison. `reference.mjs` imports
nothing.

## What is checked

| Area | Product code | Oracle | Tolerance |
| --- | --- | --- | --- |
| Sample sync | `shared/sound/timing.ts` | exact BigInt floor at 44.1, 48 and 96 kHz. Every result brackets the tick (s/r ≤ t/T < (s+1)/r). The rates share a sample only on the 1/300 s grid (gcd 300 Hz): every tick on the grid lands exactly at every rate, and off the grid at least one rate cannot. | exact |
| Round trip | `sampleToTick` | `tickToSample(sampleToTick(s)) = s`, and one tick earlier gives s − 1. Checked for flicks and for a 240 000 ticks/s base that does not divide 44.1 or 96 kHz. | exact |
| Impulse response | `shared/sound/offline.ts` | an impulse in an ambient bed gives exactly float32(1/√2) on each side at its sample and zero energy elsewhere, for starts on either side of a block edge. Also superposition, and a 77-sample shift that moves the output by exactly 77 samples. | 0; 1e-7 |
| Reference filter | none in product | RBJ low-pass biquad with Q = 1/√2. Magnitude is 1 at DC, 0 at Nyquist and 1/√2 at the cut-off. The poles lie inside the unit circle. The impulse response sums to the DC gain, and its energy equals the spectral energy (Parseval). | 1e-9 |
| MVR axes | `shared/export/mvr-transform.ts`, `parseMatrix` | the axis map (x, y, z) → (x, −z, y) has determinant +1, so it keeps handedness. Positions reach MVR millimetres and come back through the 6-decimal text to within 1e-9 m. The pan and gain of a source do not change over the trip, and left stays left. | 1e-9 |

The magnitude tolerance is a floating-point bound. Near DC, 1 + a1 + a2
cancels, and the error grows like ε / ω². The 1e-9 bound holds for fc / fs ≥ 1e-3.

## Adversarial evidence

Fourteen wrong products are caught:

- a float product past 2^53 (tick 4 000 001 013 632 000 at 44.1 kHz)
- rounding instead of flooring
- `sampleToTick` flooring
- `sampleToTick` one tick late
- a wrong flick constant
- a renderer that starts one sample late
- a renderer that snaps starts to the block
- an ambient bed at unity gain
- a soft-clipping, non-linear renderer
- a left-right mirror in the MVR conversion
- a Y/Z swap without the sign change
- millimetre rounding
- unreadable matrix text
- a reversed pan

Seventeen tampered receipts are refused.

Under flicks, flooring and ceiling in `sampleToTick` cannot be told apart:
705 600 000 divides every rate in use. The 240 000 ticks/s base is the one that
catches that mutant.

## Not run

- `product-filter`: no filter, EQ or convolution exists in the product.
- `browser-audio`
- `physical-output`
- `gltf-usd-ifc-conformance`: waits on #590, #591 and #583. There is no USD reader.
- `mvr-receiver-audio`: #593 is in PR #656, and no receiver places audio sources.
- `envelope-binding`: waits on #583.

These are fixture results, not acceptance.

## Shared contracts

The axis map is the product's own documented convention (`mvr-transform.ts`).
Its geometric properties, such as rigid transforms and orientation under C R C⁻¹,
belong to Session 06's #618. This library checks only what the conversion does to
what a listener hears.

## Rollback

Revert the commit. It adds new files under
`scripts/intelligence/domain/oracles/audio-interop/`, this page and one CI
step. It changes no product code.
