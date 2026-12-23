# CAD verification receipts (SCENO-INT-09, #589)

`scripts/intelligence/cad-receipts.mjs` turns the existing OpenCascade
readbacks into `sceno.intelligence.domain-receipt/v1` records ([schemas.md](schemas.md),
#583), with `domain: "cad"`. Each receipt says what was read (by digest), what
was expected, what OpenCascade measured, with what tolerance, and the outcome
the builder worked out from those numbers.

It adds evidence. The existing checks, `scripts/check-cad-step.py` and
`scripts/native-cad/verify-assembly.py`, still run and still fail the job on
their own. The only changes to them are two report fields (below).

## Run

The `cad-readback` CI job already writes the readbacks. One step after them
builds the receipts, and they are uploaded with the readbacks in the
`cad-readback` artifact under `receipts/`:

```bash
python -m pip install -r scripts/cad-validate-requirements.txt
node --import tsx script/evaluate-cad-parts.ts test-results/cad/custom
node --import tsx scripts/export-validation/templates.ts test-results/cad/templates
python scripts/check-cad-step.py test-results/cad/custom --self-test --report test-results/cad/custom/readback.json
python scripts/check-cad-step.py test-results/cad/templates --self-test --report test-results/cad/templates/readback.json
node --import tsx scripts/native-cad/assembly-fixture.ts test-results/cad/native
python scripts/native-cad/verify-assembly.py test-results/cad/native --self-test --report test-results/cad/native/readback.json
node scripts/intelligence/cad-receipts.mjs test-results/cad --out test-results/cad/receipts --tested-sha "$(git rev-parse HEAD)"
```

`--measured-at` (UTC time) and `--repository` are optional. Under GitHub
Actions the receipt's `run` is `{ id, attempt, job }` from the run; locally it
is `null`. The tested commit is the checked-out commit (on a pull request, the
merge commit CI tested).

The offline tests need no CAD kernel:

```bash
node --test scripts/intelligence/cad-receipts.test.mjs
```

## Checks

| `check` | One receipt per | Inputs (role) | Source of expected values |
|---|---|---|---|
| `cad.step-readback` | STEP file in a validation contract (`custom/`, `templates/`) | `step`, `contract`, `readback` | The authored contract `validation-contract.json` |
| `cad.assembly-readback` | The native assembly (`native/`, #389) | `step`, `archive`, `manifest`, `recipe`, `readback` | The analytic values in `verify-assembly.py` (`expected_solids()`), now written to its report as `expectedSolids`; counts from the manifest |
| `cad.supplemental-readback` | Planar features and oblique cylinder | `step`, `manifest`, `recipe`, `readback` | The existing analytic expected values from `supplemental()` in the independent readback |

`oracle` is `{ name: "cadquery-ocp", version: <installed version>, independent: true }`:
OpenCascade, not the TypeScript writer under test, measured the files.
`receiver` is `null`. OpenCascade is a parser library, and no CAD application
received these files. **A receipt here is not CAD application acceptance, a
fabrication check or a structural certification.** `environment` is
`{ kind: "software", platform: "<os> <arch>", backend: "opencascade", driver: null }`.

## Measurements

| Name | Quantity, unit | Tolerance | Notes |
|---|---|---|---|
| `dimension.x`, `.y`, `.z` | length, mm | 0.001 | Bounding-box size, in contract axis order |
| `bounds.min-x` … `bounds.max-z` | length, mm | 0.001 | Only when the contract states `minMm` / `maxMm` (templates) |
| `volume` | volume, mm3 | max(0.001, expected × 1e-9) | Signed mass, so an inverted shell fails |
| `topology.solids`, `topology.faces` | count | 0 | When the contract states them |
| `topology.brep-valid` | count | 0 | 1 when `BRepCheck_Analyzer` accepted the shape |
| `length-unit` | length, mm | 0 | Millimetres per file length unit, read by this builder from the STEP text (`GLOBAL_UNIT_ASSIGNED_CONTEXT`), independently of OpenCascade. Expected 1. |
| `assembly.part-definitions`, `assembly.part-occurrences` | count | 0 | Manifest against readback |
| `solid.<id>.volume` | volume, mm3 | 0.001 | Per occurrence |
| `solid.<id>.area` | area, mm2 | 0.001 | |
| `solid.<id>.centroid-x`, `-y`, `-z` | length, mm | 1e-5 | World position after nested placement |
| `analytic.diameter-1`, `-2` | length, mm | 1e-6 | The two cylindrical faces of the oblique feature fixture |

The tolerances are the checkers' own, held as constants in the builder
(`TOLERANCES`). A tolerance written in a report is ignored, so a report cannot
loosen its own check. The receipt uses `|actual - expected| <= tolerance`.
`check-cad-step.py` uses `<` for dimensions and bounds, so the receipt is at
most as strict as the gate. The gate still runs first.

## Outcomes and failure handling

- **Passed:** every measurement passes.
- **Failed:** any measurement fails. The receipt is still written, with the
  values that failed, and the command exits 1.
- **Incomplete:** a contract case or an expected solid has no readback.
  Its measurements are `unmeasured` (`actual: null`) and the command exits 1.
  A missing measurement is never read as a pass.
- **Unavailable:** nothing was measured.

**Refused:** the command exits 2 and writes nothing when the inputs do not
describe each other:

| Code | When |
|---|---|
| `READBACK_DIGEST_MISMATCH` | The readback, manifest or archive digest is not the digest of the file on disk |
| `READBACK_UNBOUND` | A STEP readback has no `sha256` (a report from before this change) |
| `READBACK_NO_EXPECTED` | The assembly readback has no `expectedSolids` |
| `UNEXPECTED_FIXTURE` | A readback of a file or solid the contract does not list |
| `DUPLICATE_FIXTURE` | A file or solid listed twice |
| `UNSAFE_PATH` | A file name with a directory part, `..`, or an unsafe id |
| `MALFORMED_REPORT`, `NON_FINITE` | Not JSON (including Python's `NaN`), wrong shape, or a non-finite number |
| `UNKNOWN_READER` | The report's reader is not OpenCascade |
| `UNSUPPORTED_CONTRACT` | Contract version not 1, file units not mm, no cases |
| `AMBIGUOUS_UNITS` | STEP contexts assign different length units |
| `MISSING_INPUT` | A file the receipt would cover is absent |

Every receipt also passes `validate('domain-receipt', …)` before it is
written. The shared validator recomputes each outcome, so a receipt edited to
claim a pass is rejected (the test shows this).

## Fixtures

`scripts/intelligence/fixtures/int-09/` holds copies of real output: two STEP
cases (custom `part-0`, template `platform`) with their contract and
OpenCascade readback, and the native assembly with its archive, manifest,
recipe and readback. All are synthetic, generated by the repository's own
fixture scripts with fixed timestamps.

The tests mutate copies and expect the matching measurement to fail:
- volume +0.1 %;
- width and depth swapped;
- a face added, a solid lost and an invalid B-rep;
- placement moved 1 mm;
- the file written in metres;
- an assembly solid 1 mm3 smaller, with the report's tolerance loosened;
- an occurrence lost.

They also cover each refusal above, missing readbacks (incomplete), inch
units, and determinism: the same inputs give the same record digest.

The supplemental receipts bind each STEP and recipe against both the manifest
and the OpenCascade report. They record B-rep validity, one solid, file length
units, volume, area, centroid, the count of cylindrical faces, and diameters
where expected. An absent measurement cannot pass. Historical assembly-only
artifacts with no supplemental files remain readable.

## Not covered

These are reported as unknowns, not as passes:
- Any CAD application (FreeCAD, Rhino, SolidWorks and so on). No receiver is
  recorded until a dated application record exists.
- Angle and solid-angle units. Only the length unit is measured.

## Rollback

Revert the commit. The receipts are uploaded evidence only: no product code,
migration, deployment or stored data depends on them. Removing only the CI
step stops the receipts and keeps the two extra report fields (`sha256`,
`expectedSolids`), which nothing else reads.
