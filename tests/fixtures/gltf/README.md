# Licensed glTF compression regressions

Source: [Khronos glTF Sample Assets](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea).
Exact source URLs, source SHA-256 hashes, output hashes and revision are in
`manifest.json`. Tests use committed files and make no fixture downloads.

| Fixture | Attribution and license | Compression |
| --- | --- | --- |
| `draco.glb` | Box © 2017 Cesium, CC BY 4.0 | Required `KHR_draco_mesh_compression` |
| `meshopt.glb` | Meshopt Cube Test, Arseny Kapoulkine (2025); model CC0 1.0, metadata CC BY 4.0 | Required `KHR_meshopt_compression`, quantization; virtual fallback buffer |
| `basis.glb` | Anisotropy Barn Lamp © 2023 Wayfair LLC, Eric Chadwick, CC BY 4.0 | Required `KHR_texture_basisu`, UASTC + Zstandard; PBR, anisotropy, clearcoat, transmission, volume |
| `draco-etc1s.glb` | A Beautiful Game © 2020 ASWF/MaterialX Project; glTF conversion © 2022 Ed Mackey, CC BY 4.0 | Draco geometry + Basis ETC1S textures together |

See each accompanying `*-LICENSE.md`; trademarks are excluded by upstream.
Box, Meshopt Cube Test and Anisotropy Barn Lamp are repackaged from their glTF
variants as self-contained GLB. JSON resource references/offsets change;
compressed geometry, texture bytes, materials, transforms, hierarchy and
animations are preserved. A Beautiful Game is the original GLB, unchanged.
These are independent decoder fixtures, not Meshy/Tripo provider evidence.

To refresh deliberately: `node scripts/prepare-gltf-fixtures.mjs` (network
required; pinned revision). Review licenses, provenance and generated diffs.
To reproduce offline: `npm run test:e2e -- --grep 'decodes|disguised OBJ'`.
