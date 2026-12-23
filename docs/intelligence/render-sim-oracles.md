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
| Integrators | none in product | observed order of explicit Euler, semi-implicit Euler, RK4 on x'' = -w^2 x, from position and velocity together, at three end times and two step counts; explicit Euler energy grows by exactly (1 + w^2 dt^2)^n; semi-implicit keeps its modified energy | 0.1; 1e-9 |
| Walk collision | `shared/lens/games/collision.ts` | swept time of impact (slab method) against the expanded box; step-up height; ramp height; tunnelling threshold; grazing a side or stopping on a face is not a hit | exact labels; 1e-12 m; 1e-9 m |

`reference.mjs` imports nothing, and a test enforces that. The product
functions are injected, and sixteen deliberately wrong products are each
caught (aspect ignored, no culling, a dropped triangle, a reversed tie rule,
ignored samples, wrong exposure or ambient, intensity off by pi, distance not
squared, a throwing rasterizer, collision ignored, radius ignored, step height
ignored, ramp reversed, jitter seed ignored, touching counted as a hit). Twenty-three tampered receipts are refused.

The time-of-impact reference treats the box as open: contact means entering its
interior. Degenerate cameras, a light on the shaded point and a system with no
energy are refused rather than given a number.

## Findings (measured, not fixed here)

- **Discrete collision can tunnel.** `stepCapsule` tests only the destination,
  so a step of at least wall thickness + 2 x capsule radius passes through
  (0.9 m measured for a 0.2 m wall). The walk loop caps a frame at 0.1 s, so the
  default 6 m/s moves at most 0.6 m, below the 0.7 m floor of any threshold:
  default settings cannot tunnel. The games schema allows `runSpeed` up to
  100 m/s (10 m a frame), which passes through walls thinner than 9.3 m. A fix
  belongs to the games lens owners: clamp the step, sub-step, or sweep.
- **No tie-break fill rule.** With all four edges exactly on pixel centres the
  CPU reference covered 229 pixels where inclusive edges give 231: two pixels
  on one centre-aligned edge fall out by rounding. Shared edges show no cracks.
  It matters only if a GPU renderer is later compared pixel-exact on
  centre-aligned edges; the visual comparison band already absorbs it.

## Not run

`gpu-renderer` (`GPU_RENDERERS` is empty), `shader-validation` (no shader
source in the repository), `physics-integrator` (the product has none; the
integrator oracles check the library and wait for a binding),
`continuous-collision` (stepCapsule is discrete by design),
`physical-device` and `envelope-binding`. These are fixture results on the CPU reference, not
acceptance.

## Shared contracts

The SCENO-INT-03 envelope schema (#583, Session 01) is now on main. It has no
domain for rendering or simulation results, and adding one is a new schema version, so this
payload is not bound to it until #583's owner agrees one. Axis conversions between
Y-up metres and Z-up millimetres belong to Session 06's geometry oracles
(#618) and are not repeated here.

## Rollback

Revert the commit. It adds files under
`scripts/intelligence/domain/oracles/render-sim/`, this page and one CI step,
and changes no product code.
