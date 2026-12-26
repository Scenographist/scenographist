# Geometry oracles (SCENO-INT-38, #618)

`scripts/intelligence/geometry-oracles.mjs` is a dependency-free library
(node built-ins only) of independent expected values for geometry checks:
exact predicates, intersections, transforms, mesh topology, volume and B-rep
counts, each with an analytical expected value or a numerical error bound.

It writes no receipts and adds no receipt domain. Receipt builders such as
the CAD (#589), export (#590) and spatial (#591) ones, and any test, can import
it as their source of expected values. No receipt builder does yet; see
[Not covered yet](#not-covered-yet).

The contract is versioned: `ORACLE` is `{name: 'geometry-oracles', version:
'2.0.0'}`. A change to a sign convention, a bound, a refusal or a verdict is a
new major version.

| Version | Change |
|---|---|
| 1.1.0 | Absolute coordinate bounds for proper crossings. |
| 2.0.0 | `meshTopology` counts `duplicateFaces`. `watertight` needs none, and `genus` is null unless the mesh is watertight. Before, a triangle and its reversed copy were watertight with genus 0, and a closed mesh with a degenerate face had a genus (Scenographist/model#61). All other counts, and every volume, are unchanged. |
A builder that uses the library should record that value as its
receipt's `oracle` (name and version).

## Run

```bash
node --test scripts/intelligence/geometry-oracles.test.mjs
```

CI runs it with the other one-level tests: `node --test
scripts/intelligence/*.test.mjs` in the `workflow-lint` job. No workflow
changes.

## What it gives

Bounds use the unit roundoff u = 2^-53 of round-to-nearest doubles and
`gamma(n) = n·u / (1 − n·u)`. A bound covers the rounding of the operations
written in the library in that order. It says nothing about the error of
whatever made the inputs (a tessellator, a CAD kernel, a scanner).

| Area | Functions | Exact or bounded |
|---|---|---|
| Exact arithmetic | `dyadic`, `commonScale`, `dyadicToNumber` | Each finite double read as n · 2^e with n a BigInt. `dyadicToNumber` rounds to nearest, ties to even. |
| Predicates | `orient2d`, `orient3d`, and their `Exact`, `Detail` and `Naive` forms | Exact sign for every finite input. A float evaluation with Shewchuk's stage-A bound decides easy cases. BigInt arithmetic decides the rest. `Detail` says which stage decided. `Naive` is unprotected and is there only for comparison. |
| Intersections | `segmentIntersection2d`, `onSegment2d`, `aabbIntersection` | Exact classification: proper, touch, overlap or disjoint for segments; overlap, touch or disjoint for boxes. Touch and overlap points and the overlap box are exact. A proper crossing is rounded to nearest, ties to even, from an exact rational. The compatibility flag remains `pointExact: false`. `pointErrorBound` gives two absolute bounds, zero for an exact coordinate, half a rounding step otherwise, rounded up to the smallest positive subnormal when needed. The box overlap volume rounds the exact product of the three extents and carries an absolute rounding bound. |
| Transforms | `rotationMatrix`, `quarterTurnMatrix`, `applyRotation`, `rotationErrorBound`, `placePoint`, `trigErrorBound` | The convention of `shared/lens/geometry.ts`: degrees, X applied first, then Y, then Z (M = Rz·Ry·Rx). Quarter turns give exact integer matrices. `applyRotation` uses the product's operation order, so `rotationErrorBound` (Euclidean) applies to that function's output. |
| Axis change | `Y_UP_TO_Z_UP`, `Z_UP_TO_Y_UP`, `yUpToZUp`, `zUpToYUp`, `conjugateYUpToZUp`, `sceneMetresToZUpMillimetres` | Scene (right-handed, Y-up, metres) to exchange (right-handed, Z-up): C(x, y, z) = (x, −z, y), as `shared/export/mvr-transform.ts` and `toZUp` do it. C is the exact +90° turn about X, so handedness is kept. Points and orientations (C·R·Cᵀ) convert exactly, because C only moves and negates components. Metres to millimetres rounds once per component, within u·‖1000v‖. A scene turn about +Z becomes a turn about −Y, not +Y. A test shows that renaming Euler axes gets this sign wrong. |
| Mesh topology | `meshTopology`, `checkMesh`, `exactlyCollinear3` | Exact counts: boundary edges, non-manifold edges and vertices, edges wound the same way by both neighbours, degenerate faces (repeated index or exactly collinear corners), repeated faces (the same three indices in any order, counted after the first), components, Euler characteristic, genus, and `watertight`. |
| Volume | `exactSignedVolume6`, `meshVolume` | Exact six-times-volume as n · 2^e, and a float divergence-theorem volume with a rounding bound. Extreme coordinate scales use the exact sum before rounding. |
| Analytical solids | `analytic.box`, `analytic.cylinder`, `analytic.sphere`, `analytic.regularPrism` | Volume and area with bounds that include the rounding of `Math.PI`, `Math.sin` and `Math.cos`. B-rep counts are given for the box and for the cylinder as OpenCascade builds it (one seam edge). The regular prism is what a cylinder tessellated with n segments encloses, with its chordal deviation. |
| B-rep | `eulerPoincare` | V − E + F − (L − F) = 2(S − G), over counts as a CAD reader reports them. Loops default to faces and genus to 0. |
| Generators | `boxMesh`, `prismMesh`, `torusMesh` | Deterministic, closed and outward-wound meshes for expected-value tests: genus 0, 0 and 1. |

## Failure handling

Refusals throw `GeometryOracleError` with a stable `code`:

| Code | When |
|---|---|
| `NON_FINITE` | A coordinate, angle or value is NaN, ±Infinity or not a number. |
| `MALFORMED_INPUT` | A point has the wrong number of components, a box has min > max, a size is not positive, `gamma(n)` is out of range, or B-rep counts are not non-negative integers or have fewer loops than faces. |
| `MALFORMED_MESH` | A mesh has no vertices or triangles array, a vertex that is not three numbers, or a triangle index that is not an integer naming a vertex. |

A box or mesh volume outside binary64's finite range is refused with
`NON_FINITE`. A positive volume that rounds to zero has a nonzero bound. The
finite extreme fixtures cover an intermediate overflow with a representable
answer and a volume below the smallest subnormal.

When a bound comes out vacuous (larger than the value it bounds), believe it.
`meshVolume` on a small box a million units from the origin gives −27 for a
true volume of 0.126 and a bound of about 2,000. Use `exactSignedVolume6`
there, or translate the mesh before measuring.

## Fixtures and evidence

All synthetic. They are in `scripts/intelligence/fixtures/int-38/`, each with a
versioned `fixtures` name. The expected values are derived by hand, and the
derivations are written in the files. The library does not compute them.

- `predicates.json` has orient2d and orient3d cases. They include Kettner et
  al.'s classroom case, where c is one ulp above y = x and naive float
  evaluation returns 0 instead of +1, and a subnormal triangle whose float
  products underflow.
- `segments.json` has crossing, T junction, shared endpoint, collinear
  overlap, end to end, apart, parallel, an endpoint one ulp off the line, and
  point segments.
- `meshes.json` has positive cases (a tetrahedron and a box) and negative cases:
  - a missing triangle;
  - one flipped triangle;
  - three triangles on one edge;
  - two tetrahedra sharing a vertex;
  - a collinear triangle;
  - a triangle one ulp from collinear, which is not degenerate;
  - a triangle with a reversed copy, with a rotated copy, and three times;
  - a tetrahedron beside a doubled triangle;
  - a face with a repeated index, and a closed tetrahedron with one flat side;
  - an open square of two triangles;
  - malformed meshes.

The tests also check:
- **Analytical sign grids.**
  - orient2d over 128 × 128 ulp-spaced points near y = x, where the true sign
    is sign(py − px). Naive evaluation is wrong on more than 1,000 of the
    16,384 points.
  - orient3d over 64 × 64 points near z = x + y.
- **Rotations.**
  - All quarter-turn rotations against exact integer results.
  - 30, 45 and 60 degree rotations against closed forms.
- **Volumes.**
  - Mesh volumes against the exact volume.
  - Prism meshes against the analytical regular prism and the cylinder.
  - Euler characteristic and genus of the generated box, prism and torus
    meshes.
  - Euler–Poincaré on box, cylinder and torus counts, with negative controls.

Mutation checks were run by hand: each weakening was applied and then reverted.

| Weakening | Failing tests |
|---|---|
| orient2d without its exact fallback | 3 |
| orient3d without its exact fallback | 2 |
| Orientation check removed | 1 |
| Vertex manifoldness check removed | 1 |
| Volume determinant error dropped | 1 |
| Collinear detection removed | 1 |
| Repeated faces allowed in `watertight` | 2 |
| Degenerate faces allowed in `watertight` | 1 |
| Genus given for a refused mesh | 2 |
| Repeated faces compared in corner order | 3 |
| Repeated faces reported once, not counted | 2 |
| Touching segments counted as crossing | 1 |
| Axis-change orientation signs dropped | 1 |
| Axis change made a mirror instead of a turn | 3 |

Dividing the rotation bound by 10 fails no test. That bound is conservative:
it stays under 140u·‖v‖ for angles within ±360 degrees, and a test checks this
so that it cannot become vacuous.

## Not covered yet

- **No receipt builder calls the library yet.** Wiring #589, #590 or #591 to
  it changes their receipts' `oracle` field and is a separate change.
- **Candidate consumers.** Session 07's render and simulation oracles (#657)
  leave axis conversions to this library. The product's
  `shared/export/mvr-transform.ts`, `toZUp` and
  `shared/speckle-mapping.ts` could be tested against it, as could
  `shared/native-cad/planar.ts`, which uses a naive float orientation for
  segment crossing. The product code is unchanged here.
- **Not in this library:**
  - triangle–triangle and segment–triangle intersection in 3D;
  - incircle and insphere;
  - mesh self-intersection;
  - faces that coincide on separate vertices. `meshTopology` compares indices,
    so weld a mesh before relying on its verdict;
  - surface area with a bound;
  - rotations by matrices that are not built from angles;
  - curved B-rep geometry. Only topology counts and closed-form solids are
    covered.
- `rotationErrorBound` covers the rounding of the rotation. It does not cover
  an angle that is itself off. `trigErrorBound` assumes `Math.sin` and
  `Math.cos` are within one ulp, which holds for V8's fdlibm-derived
  implementations. The tests confirm it for the angles they use.

- **Raw volume is not a verdict.** `meshVolume` and `exactSignedVolume6` sum
  any indexed mesh, closed or not. Use them as a solid's volume only when
  `watertight` is true. Even then the faces may cross, or lie on each other
  without being the same: a square folded flat with two different diagonals is
  watertight with genus 0 and volume 0.

## Rollback

Delete `scripts/intelligence/geometry-oracles.mjs`, its test,
`scripts/intelligence/fixtures/int-38/`, this document and its README row.
`scripts/intelligence/calculators.mjs` imports box, placement and unit
functions from it, so revert that first. No workflow names it.

To undo 2.0.0 only, revert its commit. No receipt records this oracle version.
