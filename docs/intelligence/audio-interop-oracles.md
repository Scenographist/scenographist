# Audio, temporal and spatial interoperability oracles (SCENO-INT-40, #620)

This page covers the audio-side part of #620. glTF, USD, IFC and MVR geometry is checked
elsewhere in CI ([below](#format-conformance-and-independent-readers)), so every receipt
lists it as not run here.

```bash
node --import tsx --test scripts/intelligence/domain/oracles/audio-interop/*.test.ts
node --import tsx scripts/intelligence/domain/oracles/audio-interop/oracle.ts --out audio-interop-oracle.json
```

The receipt is `scenographist.audio-interop-oracle/1`, with domain `oracle-audio`,
device class `software` and evidence kind `fixture`. `validate.mjs` checks it
closed and recomputes every verdict. Tolerances are fixed in `tolerances.mjs`
(`audio-interop-tolerances/2`) before comparison. `reference.mjs` imports
nothing.

## Two levels of check

`validate.mjs` checks that a receipt is well formed and agrees with itself. That is not
evidence: a receipt with one invented case that agrees with itself also passes. To use a
receipt as evidence, replay it from a clean checkout of the commit you trust:

```bash
node --import tsx scripts/intelligence/domain/oracles/audio-interop/oracle.ts --verify audio-interop-oracle.json --sha <trusted commit>
```

This rebuilds the receipt and refuses any difference in the cases, inputs, expected and
actual values, file digests or not-run list. It also refuses a missing or different
commit, uncommitted changes and a failing verdict. Floating-point values may differ by
1e-12 between machines. A match shows that the receipt describes this source, not who
made it: signing belongs to #584 and #586.

## Work it out from the receipt alone

Each case's `inputs` hold everything its expected value depends on. `recompute.py` reads only
those inputs and works the expected value out again in Python, without the product or the
JavaScript reference. A missing input is a failure that names the case:

```bash
python3 -I scripts/intelligence/domain/oracles/recompute.py RECEIPT.json
```

It also prints how many cases are true by definition, such as an error that must be zero.
Those have nothing to work out. The check covers arithmetic only; `--verify` is what ties the
actual values to a commit.

## What is checked

| Area | Product code | Oracle | Tolerance |
| --- | --- | --- | --- |
| Sample sync | `shared/sound/timing.ts` | exact BigInt floor at 44.1, 48 and 96 kHz. Every result brackets the tick (s/r ≤ t/T < (s+1)/r). The rates share a sample only on the 1/300 s grid (gcd 300 Hz): every tick on the grid lands exactly at every rate, and off the grid at least one rate cannot. | exact |
| Round trip | `sampleToTick` | `tickToSample(sampleToTick(s)) = s`, and one tick earlier gives s − 1. Checked for flicks and for a 240 000 ticks/s base that does not divide 44.1 or 96 kHz. | exact |
| Impulse response | `shared/sound/offline.ts` | an impulse in an ambient bed gives exactly float32(1/√2) on each side at its sample and zero energy elsewhere, including samples 127 and 128, the two sides of a block edge. Also superposition, and a 77-sample shift that moves the output by exactly 77 samples, both over every sample of both channels. | 0; 1e-7 |
| Reference filter | none in product | RBJ low-pass biquad with Q = 1/√2. Magnitude is 1 at DC, 0 at Nyquist and 1/√2 at the cut-off. The poles lie inside the unit circle. The impulse response sums to the DC gain, and its energy equals the spectral energy (Parseval). | 1e-9 |
| MVR axes | `shared/export/mvr-transform.ts`, `parseMatrix` | the axis map (x, y, z) → (x, −z, y) has determinant +1, so it keeps handedness; the product's own map is measured as well as the reference. Positions reach MVR millimetres and come back through the 6-decimal text to within 1e-9 m. After the trip, pan, gain and both channel levels equal the reference values for the original position, and left stays left. | 1e-9 |

The magnitude tolerance is a floating-point bound. Near DC, 1 + a1 + a2
cancels, and the error grows like ε / ω². The 1e-9 bound holds for fc / fs ≥ 1e-3.

## Adversarial evidence

Nineteen wrong products are caught:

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
- pan and gain wrong by the same factor everywhere
- channels swapped while the reported pan is right
- an error in the right channel only
- a sample dropped at the block edge
- a mirrored product axis map

Seventeen tampered receipts are refused.

Under flicks, flooring and ceiling in `sampleToTick` cannot be told apart:
705 600 000 divides every rate in use. The 240 000 ticks/s base is the one that
catches that mutant.

## Not run

- `product-filter`: no filter, EQ or convolution exists in the product.
- `browser-audio`
- `physical-output`
- `gltf-usd-ifc-conformance`: not in this receipt. The next section says where it runs.
- `mvr-receiver-audio`: no receiver places audio sources.

These are fixture results, not acceptance.

## Format conformance and independent readers

These checks run in CI on synthetic scenes. None of their results is part of this receipt.

**This repository's own readers.** `scripts/intelligence/format-conformance.ts` compares one
scene across GLB, USD, DXF, IFC and MVR ([format-conformance.md](format-conformance.md)).
The readers share no code with the exporters, but the same project wrote both.

**Third-party readers.** They read files written by the product's exporters:

| Format | Reader and pinned version | CI job |
|---|---|---|
| GLB | Khronos glTF Validator 2.0.0-dev.3.10 | `validate` |
| GLB | pygltflib 1.16.5 | `export-parsers` |
| USD | OpenUSD, `usd-core` 26.11 | `export-parsers` |
| DXF | ezdxf 1.4.5 | `export-parsers` |
| IFC | IfcOpenShell 0.9.0.post1 | `export-parsers` |
| MVR and GDTF | pymvr 1.0.7 and pygdtf 1.4.5 | `mvr-interop`, `export-parsers` |

**Applications.** The `receiving-blender` job imports files without a window: glTF and DXF in
Blender 4.0.2, glTF and USD in Blender 5.3.1 (`bpy`), and MVR in BlenderDMX 2.3.2.

A reader that opens a file does not show that a CAD, BIM, lighting or engine application
accepts it, and no person has checked these imports. The versions are pinned in
`package.json`, `scripts/export-validate-requirements.txt`, `scripts/mvr/requirements.txt`
and `scripts/receiving/requirements.lock`.

## Shared contracts

The axis map is the product's own documented convention (`mvr-transform.ts`).
Its geometric properties, such as rigid transforms and orientation under C R C⁻¹,
belong to Session 06's #618. This library checks only what the conversion does to
what a listener hears.

## Rollback

Revert the commit. It adds new files under
`scripts/intelligence/domain/oracles/audio-interop/`, this page and one CI
step. It changes no product code.
