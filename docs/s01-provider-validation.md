# S01 provider-output compatibility check

Verified on 7 December 2026 using the production Studio viewport and its
`GLTFLoader`, without a provider key or paid generation.

## Source and identity

[Meshy's Text to 3D API documentation](https://docs.meshy.ai/en/api/v2/text-to-3d)
provides a public link labelled as the original GLB returned by the API,
separate from its web-optimised preview. The tested file is the
[original Meshy 7.5 textured output](https://cdn.meshy.ai/webapp-assets/doc/try-it/v2/text-to-3d/originals/meshy-7-5-tex-2k.4c6e27d06865.glb).

| Property | Observed value |
| --- | --- |
| Bytes | 40,099,584 |
| SHA-256 | `4c6e27d06865e6bf031955cb118018478bf225f90996e002db5d13cee085d3b9` |
| GLB version | 2 |
| Generator | `pygltflib@v1.16.5` |
| Meshes / primitives | 1 / 1 |
| Triangles | 1,231,332 |
| Images | 1 embedded JPEG base-colour texture, no external image URI |
| Material | double-sided opaque PBR; metallic 0, roughness 0.8, white base factor |
| Primitive | mode 4 (triangles); indexed POSITION, NORMAL, TEXCOORD_0 |
| Hierarchy | 1 scene → node 0 → mesh 0; identity 4×4 node matrix |
| Required / used extensions | none |

## Browser result

The original bytes were loaded through Studio's normal owned asset resolver in
Chromium with WebGL. The model rendered with its texture, produced no
page errors or measured-box fallback, and needed no Draco, Meshopt or Basis
extension decoder. Selecting it, moving it to x = 2.0 m and reading the scene
back confirmed it remained individually editable with its assigned 2.0 m box.

This tests a real provider-produced file, not a locally authored cube or a
web-optimised substitute. It does not claim compatibility with every possible
provider output or verify a fresh paid generation request. Unsupported assets
still retain the measured-box fallback with an error message.

## Reproduce

Download the public original to a local file, then run:

```sh
PROVIDER_GLB_PATH=/absolute/path/to/meshy-original.glb npm run test:e2e -- --grep 'original Meshy'
```

Install Chromium first with `npx playwright install chromium`, or set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to an installed Chromium executable.
The test checks the SHA-256, parses the extension requirements and loads the
actual bytes in the viewport. It attaches its result to the JSON test report.

The fixture is not redistributed in Git. CI skips this one optional test when
`PROVIDER_GLB_PATH` is absent; the four offline browser regressions still run.
S08 reverified the original on 8 December 2026 through real local R2. The sample
exceeds the generic upload route's 25 MB limit, so the opt-in browser test now
stages its unchanged bytes with Wrangler's explicit `--local` R2 command in the
disposable E2E bucket, matching the provider result storage path. It verifies
the SHA-256 again after downloading through the real authenticated `/api/assets`
route, then uses Studio's normal resolver. There is no intercepted asset
response, upload-limit change, provider request or production storage access.

## User-specified Lizard Grunt candidate

The [SLOP AI GAMES source page](https://slopaigames.com/downloads-models)
attributes its models to **Meshy**, under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), with credit to Meshy.
The [downloaded ZIP](https://slopaigames.com/models/lizard-grunt-9bfd883886.zip)
has SHA-256 `9bfd8838861139d5cad1599fe8396580d32e1cec060d9b26f9e9daf0ebf7e835`.
Its README identifies `reptilian-warrior-unrigged.glb` as the earlier unrigged
review version; the `-v2` files are rigged despite their names. We extracted
only the earlier GLB, without conversion or recompression.

| Property | Observed value |
| --- | --- |
| Bytes | 11,588,432 |
| SHA-256 | `8b2319bd00ab353aa0b870cead2525221134242235519eb5b56b85aea21af825` |
| Header | `glTF`, version 2, declared length matches file, JSON chunk type `JSON` |
| Generator | `pygltflib@v1.16.5` |
| Meshes / primitives / triangles | 1 / 1 / 15,830 |
| Material | double-sided opaque PBR; base colour, metallic/roughness, normal maps |
| Images | embedded JPEG + two embedded PNGs; no external URIs |
| extensionsUsed / extensionsRequired | both absent (empty) |
| Draco / Meshopt / KTX2 | none declared or needed by this file |

Provenance limit: the distributor credits Meshy, the README identifies the
unrigged member, and its generator is consistent with the official Meshy
sample above. Neither the README nor metadata establishes an unaltered original
provider export (there is no provider job record or provider-issued checksum).
Therefore **this candidate does not close the original-provider-export
provenance acceptance check**. The separately tested official API documentation
sample remains the direct provider-output evidence. Do not relabel this
third-party candidate as a verified original provider export.

**Owner decision, 10 December 2026: reclassified.** The Lizard Grunt is a
third-party CC BY 4.0 compatibility fixture (Meshy credited by the
distributor), not provider-export evidence. The original-provider-export
provenance check rests on the official Meshy documentation sample above, and
no further provenance record, purchase or provider job is sought for the
lizard. Its optional test below stays as a GLB and local R2 compatibility check
only. This changes no hash, test or asset, and it is not a claim that the
lizard's bytes are an unaltered provider export.

Reproduce the local R2/Studio regression with:

```sh
unzip -p lizard-grunt-9bfd883886.zip reptilian-warrior-unrigged.glb > /tmp/lizard-original.glb
LIZARD_GLB_PATH=/tmp/lizard-original.glb npm run test:e2e -- --grep 'unrigged lizard'
```

The optional test checks the exact hash, header, extension lists and embedded
PBR maps, posts the bytes to the real local `/api/assets` route, verifies the
R2 download hash, assigns the owned key to a scene object, renders it, edits its
position, and reopens it. No intercepted asset response is used for this test.
It attaches a Chromium screenshot and machine-readable findings. The fixture
is not redistributed in Git; attribute Meshy if reusing the downloaded asset.
No paid generation, production provisioning or upload-limit change is involved.

Chromium result: the unrigged candidate passed the complete local R2 round trip
and viewport/edit/reopen test, with no page errors or fallback. The viewport
reports 16,042 rendered triangles including its helper geometry; the asset
itself has 15,830. All three embedded texture inputs are present in the PBR
material. No additional decoder support is required for this candidate.
This route imports a file; it is not a provider generation job and does not
establish server-side provider provenance for that imported object.
