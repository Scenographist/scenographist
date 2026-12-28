# Rendering and simulation oracles (SCENO-INT-39, #619)

A library of deterministic reference scenes and motions with answers worked
out in closed form or by an independently written method. Each oracle states
its tolerance in `tolerances.mjs` before anything is compared.

```bash
node --import tsx --test scripts/intelligence/domain/oracles/render-sim/*.test.ts
node --import tsx scripts/intelligence/domain/oracles/render-sim/oracle.ts --out render-sim-oracle.json
```

The second command writes a receipt (`scenographist.render-sim-oracle/1`) and
exits non-zero unless every oracle passes. `validate.mjs` checks a receipt
closed: pinned tolerances, recomputed verdicts and summary, digests of the
product files and of the checker, `deviceClass: cpu-reference`,
`evidenceKind: fixture` and the required not-run areas.

## Two levels of check

`validate.mjs` checks that a receipt is well formed and agrees with itself. That is not
evidence: a receipt with one invented case that agrees with itself also passes. To use a
receipt as evidence, replay it from a clean checkout of the commit you trust:

```bash
node --import tsx scripts/intelligence/domain/oracles/render-sim/oracle.ts --verify render-sim-oracle.json --sha <trusted commit>
```

This rebuilds the receipt and refuses any difference in the cases, inputs, expected and
actual values, file digests, findings or not-run list. It also refuses a missing or different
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
| Projection | `native/render/raster.ts` `projectPoint` | own pinhole model, off-axis camera, box corners, a point behind the camera | 1e-9 px and m |
| Coverage | `rasterize` ids | pixel-centre count of rectangles with edges on whole or quarter pixels | exact |
| Fill rule | `rasterize` ids | diagonal and shared edge through pixel centres: no crack, no gap | exact |
| Depth | `rasterize` ids | nearer wins in either order; an exact tie keeps the first submitted | exact |
| Antialiasing | `rasterize` linear | edge on a stratum boundary covers exactly 3/4 of 16 samples for any seed; inside a stratum, within 1/n for one seed, and the mean over 256 seeds matches the area, so a biased or ignored jitter fails | 1e-6; 0.25; 0.015 |
| Furnace | `rasterize` linear | unlit white is exactly 1; ambient-only is albedo x ambient | 0; 1e-6 |
| Lambert and energy | `rasterize` linear | floor under a point light, per pixel; inverse square (h vs 2h is 4x); pi x radiance / irradiance = albedo | 1e-5 |
| Display colour | `native/render/color.ts` `displayByte`, with `rasterize` | IEC 61966-2-1 curve computed separately: both sides of all 255 rounding thresholds, clamping without a tone curve, and light averaged before encoding (half covered is 188, not 128) | exact |
| Palette colour | `shared/materials.ts` `linearColor` | every 8-bit value decoded by the same separate curve | 1e-12 |
| MVR colour | `shared/export/mvr.ts` `hexToCie` | xyY derived from the published Rec.709 primaries and D65, not from a rounded matrix; eight colours including black | 3.1e-4 in x and y; 0.015 in Y (0 to 100) |
| Integrators | none in product | observed order of explicit Euler, semi-implicit Euler, RK4 on x'' = -w^2 x, from position and velocity together, at three end times and two step counts; explicit Euler energy grows by exactly (1 + w^2 dt^2)^n; semi-implicit keeps its modified energy | 0.1; 1e-9 |
| Walk collision | `shared/lens/games/collision.ts` | swept time of impact (slab method) against the expanded box; along the whole move, for walls down to 1 mm and moves up to 10 m; step-up and ramp height; the same stair and ramp walked in 1, 7 and 60 steps end at the closed-form height; grazing a side or stopping on a face is not a hit | exact labels; 1e-12 m |

`reference.mjs` imports nothing, and a test enforces that. The product
functions are injected, and twenty-seven deliberately wrong products are each
caught (aspect ignored, no culling, a dropped triangle, a reversed tie rule,
ignored samples, wrong exposure or ambient, intensity off by pi, distance not
squared, a throwing rasterizer, collision ignored, radius ignored, step height
ignored, ramp reversed, a 2.2 gamma, truncated or missing display encoding, a tone curve,
undecoded palette colours, MVR colour with swapped channels, scale or order, jitter seed ignored, touching counted as a hit, only the destination checked,
a ramp's full height counted at its low edge, fixed sub-steps). Twenty-three tampered receipts are refused.

The time-of-impact reference treats the box as open: contact means entering its
interior. Degenerate cameras, a light on the shaded point and a system with no
energy are refused rather than given a number.

## Findings (measured, not fixed here)

- **No tie-break fill rule.** With all four edges exactly on pixel centres the
  CPU reference covered 229 pixels where inclusive edges give 231: two pixels
  on one centre-aligned edge fall out by rounding. Shared edges show no cracks.
  It matters only if a GPU renderer is later compared pixel-exact on
  centre-aligned edges; the visual comparison band already absorbs it.

## Fixed: walking through walls, and ramps that could not be climbed

- `stepCapsule` used to test only the destination. A move of at least wall
  thickness + 2 x capsule radius passed through (0.9 m for a 0.2 m wall), and
  the games schema allows 10 m a frame. It now checks the whole move, with one
  check between every two moments at which the capsule starts or stops
  overlapping a collider, and at least every 0.1 m. A hit refuses the whole
  move, as before.
- Until the capsule's centre was over a ramp, the ramp counted at its full
  height, so at normal speed a ramp taller than the step height could not be
  climbed from its low edge. The nearest point of the ramp is used now.

Limits: the texture decoder inside `native/render/scene.ts` repeats the sRGB curve and is not called
directly here, and the colour cases are arithmetic, not a measured display or lamp. Collision boxes are axis-aligned around rotated objects, `slopeLimit`
is not enforced while walking, and this is a preview walk, not a physics engine.

## Not run

- `gpu-renderer`: `GPU_RENDERERS` is empty.
- `shader-validation`: this receipt compiles and runs no shader. The repository has two
  kinds of shader source:
  - The WGSL in `scripts/backend-spike/src/`. On 25 December 2026 all twelve kernels were
    compared with `native/render/kernels/reference.ts` on a software device and passed. That
    run was made by hand, not in CI, and is not GPU evidence ([backend-spike.md](../backend-spike.md)).
  - The GLSL that `client/src/components/lens/fixture-light.ts` edits for the floor under
    stage lights. A client test checks that both edits still find their place. Its light
    values are not compared with this reference.
- `physics-integrator`: the product has none. The integrator oracles check the library and
  wait for a binding.
- `physical-device`: no hardware is used.

These are fixture results on the CPU reference, not acceptance.

## Shared contracts

CI writes this payload as two `domain-receipt/v2` records, `render.oracle` and
`simulation.oracle` (#583, [domain-envelopes.md](domain-envelopes.md)). Axis conversions between
Y-up metres and Z-up millimetres belong to Session 06's geometry oracles
(#618) and are not repeated here.

## Rollback

Revert the commit that added the library: files under
`scripts/intelligence/domain/oracles/render-sim/`, this page and one CI step.
The walk-step fix is a separate commit in `shared/lens/games/collision.ts` with
its oracle cases; reverting it brings both faults above back. Nothing is stored.
