# Authored segmentation regression corpus

Run `node tests/fixtures/parts/generate.mjs` to regenerate deterministic GLB2
fixtures and the JSON source corpus. All geometry is authored tetrahedra with
known bounds; these are not provider outputs. No external asset is embedded.

The cases cover nested groups, repeated names and mesh instances, multiple
primitive materials, rotations/nonuniform scale, millimetre-authored coordinates
with explicit conversion, and mirrored affine transforms. Worker adversarial
tests derive truncated/bad-length/external-resource/cyclic/invalid-transform/
invalid-bound variants. Three's independent GLTFLoader/Box3 checks transformed
bounds. Chromium checks actual triangle counts, materials, isolation, hide/show,
explosion and reopening. These fixtures do not establish semantic AI quality.
