# Export conformance receipts (SCENO-INT-10, #590)

`scripts/intelligence/export-receipts.mjs` writes one
`sceno.intelligence.domain-receipt/v1` record ([schemas.md](schemas.md), #583)
per GLB file, with check `export.gltf-validation` and domain `export`. The GLB adapter handles binary glTF. The independent parser adapter below covers DXF, PDF scale, USD/USDZ and IFC proxy fixtures.

Each file is read twice, independently:

1. **The Khronos glTF validator** (`gltf-validator`, run by
   `scripts/export-validation/gltf.mjs`): error and warning counts, and the
   draw calls, vertices and triangles it counts. It is the oracle.
2. **This builder's own parse** with `node:` built-ins:
   - the GLB header (magic, container version, declared length);
   - the chunk layout;
   - the glTF major version;
   - every buffer and image URI;
   - a recount of draw calls, vertices and triangles.

The validator's counts are the actual values and the builder's recount is the
expected value. So a disagreement between two independent readings fails the
receipt, and so does an external resource that the validator report missed.

`receiver` is `null`: the validator is a conformance checker, not a
receiving application. **A receipt here does not say any application (Blender,
Unreal, a web viewer) opened the file.**

## Run

```bash
npm ci
node --import tsx scripts/export-fixtures.ts test-results/export-validation
node scripts/export-validation/gltf.mjs test-results/export-validation
node scripts/intelligence/export-receipts.mjs test-results/export-validation --out test-results/export-validation/receipts --tested-sha "$(git rev-parse HEAD)"
node --test scripts/intelligence/export-receipts.test.mjs
```

In CI the receipts run in the `validate` job, right after `gltf.mjs`. The step
exits non-zero unless every receipt passed and prints each receipt's digest to
the job log. The receipts themselves are not uploaded: the `khronos-validation`
artifact allows `*report.json` only, and this change leaves that allowlist
alone. The uploaded `khronos-report.json` now carries each GLB's `sha256`.

## Measurements

| Name | Quantity, unit | Expected | Actual |
|---|---|---|---|
| `container.magic` | count | 1 | 1 when the header starts `glTF` |
| `container.version` | count | 2 | GLB header version |
| `container.length` | data-size, B | file size on disk | length the header declares |
| `container.json-chunk` | count | 1 | 1 when the first chunk is JSON, parses, and every chunk is aligned and in bounds |
| `format.gltf-major` | count | 2 | major of `asset.version` |
| `resources.external-uris` | count | 0 | buffers and images whose `uri` is not a `data:` URI |
| `validator.errors`, `validator.warnings` | count | 0 | validator report |
| `geometry.draw-calls`, `.vertices`, `.triangles` | count | builder recount | validator `info` |

All tolerances are 0. The geometry counts follow the validator's definition:
one draw call per mesh primitive, over every mesh in the file, whether or not a
node uses it. Triangles: `TRIANGLES` uses indices / 3; `TRIANGLE_STRIP` and
`TRIANGLE_FAN` use indices − 2; points and lines count none.

`gltf.mjs` runs the validator with external resource loading refused.
`resources.external-uris` makes that a measurement of its own. A GLB that
names `https://…` or a sibling file fails even if the report was produced
another way.

## Outcomes and refusals

- **Passed / failed:** as the measurements say. A failed receipt is still
  written, and the command exits 1.
- **Incomplete:** a GLB on disk has no entry in the report. The container
  checks are still measured; the validator values are `unmeasured`. Exit 1.
- **Refused:** exit 2, nothing written. The report does not describe the files:

| Code | When |
|---|---|
| `REPORT_DIGEST_MISMATCH` | The report's `sha256` is not the digest of the file on disk |
| `REPORT_UNBOUND` | A report entry has no `sha256` (a report from before this change) |
| `UNEXPECTED_FIXTURE` | A report entry for a file that does not exist |
| `DUPLICATE_FIXTURE` | One file reported twice |
| `UNSAFE_PATH` | An absolute path, `..`, `.` or an empty segment |
| `MALFORMED_REPORT` | Not JSON (including `NaN`), a negative or non-integer count, or an entry validated by another validator version |
| `MISSING_INPUT` | No report, or no GLB |

A malformed GLB is not a refusal. It is the thing being measured, so it fails
its container measurement.

## Fixtures

`scripts/intelligence/fixtures/int-10/` holds two GLBs from the repository's
own export fixture writer and the matching entries of the real validator
report: `contracts/engine/collision.glb` and `contracts/models/chair.glb`. The
tests rewrite copies and rebind the report's digest, so only the measurement
can catch the change.

Each of these fails the named measurement:
- **External resources:** a network buffer URI, or a sibling image file. An
  embedded `data:` image passes.
- **Malformed containers:**
  - wrong magic;
  - container version 1;
  - truncated by 16 bytes (`container.length` and `container.json-chunk`);
  - a JSON chunk that is not JSON.
- **The validator report:**
  - one error;
  - two warnings;
  - a triangle count that differs from the recount.

A GLB with no report entry gives an incomplete receipt. Every refusal above is
exercised.

**Finding, not changed here:** the validator reports `UNUSED_OBJECT` (an info,
not a warning) for `chair.glb`. Its second mesh is not used by any node. It
passes this receipt, because the counts include every mesh, as the validator
does. Whether the writer should omit unused meshes is a question for the
export owners.

## DXF, PDF, USD/USDZ and IFC parser receipts

The existing parser suites write `parser-readbacks.json` and
`ifc-readback.json` for the authored fixtures. The receipt builder checks
the asset and source digests and records the pinned parser version.
Receipts are included in the existing `export-fixtures` artifact.

- DXF records the format revision, INSUNITS, audit counts, face count and
  six world bounding coordinates per object in scene order. Coordinates use
  metres with the parser check's 2e-6 m tolerance.
- PDF records the format version, paper width and height, both physical
  rectangle edges and their counts, and the scale-bar length. The parser
  measures the transformed page vectors in millimetres. The rectangle and
  scale bar carry a 1e-5 mm bound. The paper tolerance is 1e-6 points
  converted to millimetres.

- USD records the USDA version, axis, metres per unit, layout bounds, and
  primitive counts. Bounds are in scene centimetres with the parser's
  0.001 cm tolerance. Sublayers, the film camera layer and the two referenced
  GLB inputs are digest-bound. USDZ records the packaged USDA root version,
  archive member count, stage units and metre bounds within 1e-6 m. Its
  source-copy contract is also bound by digest.
- IFC records IFC4, metres, site/storey counts and the expected proxy
  membership. Proxy bounds for the deck, flat and chair use a 0.001 m
  tolerance. The receipt's check name identifies it as proxy geometry.

```bash
python scripts/validate_exports.py export-fixtures
python scripts/export-validation/validate.py export-fixtures
node scripts/intelligence/parser-export-receipts.mjs export-fixtures export-fixtures/receipts "$(git rev-parse HEAD)"
```

The parser and product checks retain their existing thresholds. These receipts
describe synthetic fixtures and use a null receiving-application field.

## Not covered

- General IFC parametric solids and topology remain in their own readback
  check. The IFC receipt here covers proxy geometry and spatial structure for
  the authored fixture. MVR has its existing [separate receipt](mvr-receipts.md).
- The deliberate corruptions in `gltf.mjs` (missing mesh, bad material,
  overrun accessor, wrong bounds, NaN position, truncation) stay in that
  script's own gate and its `khronos-negative-report.json`.
- Opening the files in any application.

## Rollback

Revert the commit. Nothing in the product, migrations, deployment or stored
data reads these receipts. Removing only the CI step stops them. The extra
`sha256` field in `khronos-report.json` is read by nothing else.
