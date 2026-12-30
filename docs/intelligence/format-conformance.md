# Cross-format geometry conformance (SCENO-INT-40, #620)

Each exporter has its own tests. This check asks a different question: do GLB, USD, DXF, IFC and MVR put the same scene in the same place? A unit, axis, rotation-order, parenting or visibility mistake in one exporter shows up as a disagreement.

```bash
node --import tsx scripts/intelligence/format-conformance.ts
```

It exits 0 when every format conforms and 1 otherwise. `--tested-sha <sha> --out <file>` also writes one [domain-receipt/v1](schemas.md) with check `export.cross-format-geometry`.

## How it works

| Part | File |
|---|---|
| Scene, expected corners, comparison, receipt | `format-conformance.ts` |
| Readers for the five formats | `format-readers.ts` |
| The exporters under test and receipt helpers | `format-writers.mjs` (re-exports only) |

- **Scene.** No object is centred on an axis and no box has two equal sides. Two boxes turn about all three axes, two have parents, one object is hidden, and two fixtures hang on a turned bar.
- **Expected corners** come from the scene with quaternions, written separately from the exporters' matrices. One case is worked out by hand in the test.
- **Readers** use the units and up axis that the file declares, and import no exporter code. They read only the subset our exporters write and refuse anything else.
- **Tolerance** is 0.1 mm.

| Format | Compared | Members |
|---|---|---|
| GLB, DXF, IFC | 8 corners of each box | every visible object |
| USD (`layout.usda`) | 8 corners | visible objects except fixtures, which are in the lights layer |
| MVR | origin and three axes, through the nested matrices | the bar and its fixtures; MVR carries no box |

## Evidence

At `b948c28b471fef461d707803ef2ed49e50c7c581` with this change, all five conform. The largest deviation is 0.0006 mm (DXF, which rounds to six decimals); the others are under 0.0001 mm.

`npm run test:intelligence` runs its 9 tests, including damaged files: wrong units, wrong up axis, swapped or mirrored axes, wrong rotation order or direction, dropped, extra, renamed or doubly placed objects, a hidden object, and unreadable bytes. Only the damaged format fails each time.

## Limits

- This is not receiving-application acceptance. No CAD, BIM, USD or lighting program opened these files (other CI jobs [read the exporters' files with third-party tools](audio-interop-oracles.md#format-conformance-and-independent-readers)), so the receipt has `receiver: null` and `oracle.independent: false`.
- It covers boxes and rig transforms, not meshes, native CAD solids, worlds, cameras, materials, light output or site coordinates.
- A box looks the same after a half turn or a mirror about its own middle. Placement and tilt catch a mirrored scene, but not a mirrored box alone.
- DXF faces carry no object id, so boxes are matched by position.
- It checks one fixed scene, not customer exports.

To roll back, revert the commit. No exporter or product code changed.
