# Authored segmentation regression corpus

Run `node tests/fixtures/parts/generate.mjs` to regenerate deterministic GLB2
fixtures and the JSON source corpus. All geometry is authored tetrahedra with
known bounds; these are not provider outputs. No external asset is embedded.

The six valid cases cover nested groups, repeated names and mesh instances, multiple
primitive materials, rotations/nonuniform scale, millimetre-authored coordinates
with explicit conversion, and mirrored affine transforms. Worker adversarial
tests derive truncated/bad-length/external-resource/cyclic/invalid-transform/
invalid-bound variants. Three's independent GLTFLoader/Box3 checks transformed
bounds. Chromium checks actual triangle counts, materials, isolation, hide/show,
explosion and reopening. These fixtures do not establish semantic AI quality.

The additional valid cases exercise cancellation of large parent translations,
explicit repeated-name IDs and a rotated/nonuniform matrix with a mirrored child.
Three checks all six fixtures' bounds and original Red/Blue material assignments.
The new Chromium flow uses independently authored metre positions and 12 actual
mesh triangles for each additional assembly; it checks isolate, hide/show,
reopening and explode through local R2. Measure mode excludes gizmo triangles.

`invalid-cases.json` and four `invalid-*.glb` files contain a valid mesh alongside
an invalid mesh. They cover overflowing hierarchy composition, overflow confined
to Y, transformed-corner overflow and a local shear matrix. Local shear is outside
glTF's TRS-decomposable matrix contract; valid world shear from nested TRS remains
covered by the original corpus. See the [Khronos transformation rules](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#transformations).
The JSON includes the exact GLB bytes as base64 for Workers' virtual filesystem.
These are intentionally invalid authored files, not provider responses. Source
preflight must reject them before enqueue; provider-result tests must fail the
whole job without accepting only the valid subset or changing the scene.
