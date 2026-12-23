# Original export reference asset

`copied-source.usdz` is an original synthetic 2 × 1 × 3 metre cube with a
UsdPreviewSurface material. It is licensed under the accompanying MIT `LICENSE`.
It was authored with OpenUSD 26.11 by
`scripts/export-validation/make_usdz_fixture.py`; run that script to regenerate.
No provider asset, private design, external model or paid generation is involved.

The reference tests copy these bytes through the **actual** `models-usdz`
contributor with read-only storage adapters, then independently check the hash,
USDZ member alignment/storage/CRC, stage, dimensions and material binding. This
exercises copying an existing USDZ. Scenographist does not generate USDZ.
`copy-contract.json` records the source hash for each run.
