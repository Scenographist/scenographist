# S08 GLB decoder verification — issue #5

## Audit and integration

At main `a94b51d`, Studio's model cache instantiated a plain `GLTFLoader`.
Three supports compression through extension plugins, but Draco, Meshopt and
KTX2/Basis need explicit decoder configuration. None was configured, so prior
uncompressed tests did not establish compression support. See the
[official GLTFLoader configuration](https://threejs.org/docs/pages/GLTFLoader.html).

The Studio model cache now receives a configured loader per renderer:

| Format | Integration | Independent fixture |
| --- | --- | --- |
| Draco `KHR_draco_mesh_compression` | `DRACOLoader`, max 2 workers | Khronos Box; A Beautiful Game |
| Meshopt `KHR_meshopt_compression` / `EXT_meshopt_compression` | bundled `MeshoptDecoder` | Khronos Meshopt Cube Test (KHR variant) |
| KTX2/Basis `KHR_texture_basisu` | `KTX2Loader.detectSupport(renderer)`, max 2 workers | Khronos Anisotropy Barn Lamp (UASTC + Zstd); A Beautiful Game (ETC1S + Draco) |

Three and its types are pinned to **0.187.0**. All decoder JS/WASM comes from
that npm integrity-locked package, emitted by Vite to hashed same-origin URLs.
No runtime CDN, floating version or asset-selected executable URL is used.
Redistribution licenses/notices ship in `client/public/third-party/`.
WebAssembly, WebGL2 and blob workers are required. This covers Studio scene
object assets; it does not claim new compression support for unrelated parsers
such as server-side part extraction or world collider loading.

## Original provider evidence

The [live official Meshy API documentation](https://docs.meshy.ai/en/api/v2/text-to-3d)
was checked on 8 December 2026. It explicitly labels
[this download](https://cdn.meshy.ai/webapp-assets/doc/try-it/v2/text-to-3d/originals/meshy-7-5-tex-2k.4c6e27d06865.glb)
as the GLB returned by the API, separate from the web preview. The original
bytes were downloaded without conversion or recompression, and match SHA-256
`4c6e27d06865e6bf031955cb118018478bf225f90996e002db5d13cee085d3b9`
(40,099,584 bytes). This is direct provider-published provenance for the
reference export, not a claim about a newly generated owner job.

Inspection: GLB 2, one scene, one identity-transform node, one mesh with one
indexed triangle primitive (1,231,332 triangles), POSITION/NORMAL/TEXCOORD_0,
one opaque double-sided PBR material (metallic 0, roughness 0.8), one embedded
JPEG base-colour map. `extensionsUsed` and `extensionsRequired` are absent
(empty). This original needs none of the three compression decoders.

The opt-in test stages it unchanged into disposable **local** R2, rechecks the
download hash through `/api/assets`, assigns the owned key, renders with the
actual Studio cache/viewport and persists a position edit. No response
interception, paid generation or production infrastructure is involved.
The provider sample is not redistributed; set `PROVIDER_GLB_PATH` as described
in [the provider validation record](s01-provider-validation.md).

The third-party Lizard Grunt candidate still has **unverified unchanged
original-export provenance**. It is not used as conclusive provider evidence.
No conclusion about Tripo exports or all future provider settings follows
from one Meshy reference. All seven design artboards remain private; no private
link or image is part of this work.

## Validation and lifecycle

The committed licensed Khronos fixtures run offline in CI through real local
upload → R2 → authenticated download/hash check → owned asset resolver → Studio
viewport. Fixture licensing, revision, repackaging changes and source/output
hashes are recorded in `tests/fixtures/gltf/`.

Regression coverage includes repeated decoding and three scene-switch cycles,
worker termination, decoded image bitmap closure, no external decoder/asset
requests, and measured-box retention for disguised OBJ, invalid magic,
truncated chunks, mismatched lengths and unsupported GLB versions, followed by
recovery with a valid compressed asset. Existing browser coverage verifies
selection, tool/edit cache reuse and persistent WebGL contexts.

The cache releases each template once, including non-default GLTF scenes,
shared geometries/materials/textures and ImageBitmaps. Retired pending decodes
are released when they settle; decoder workers terminate afterwards, so their
promises can finish. Loads after disposal are rejected. A failed load is
evicted and may be retried. GLB envelope validation now runs before parsing;
external buffer/image references are refused because Studio's owned-asset
pipeline expects self-contained GLB.

Local type checks and build passed. After rebasing onto main `8c9b297`,
**453 Worker tests** and **100 client tests** passed. The full Chromium suite
passed **11 tests** on that base (the optional lizard test was skipped).
The four compressed fixtures passed three live SPA scene-switch cycles, with
no page errors or external decoder/asset requests and zero remaining observed
workers/image bitmaps in the empty scene. Rendered screenshots were inspected
for the lamp, Meshopt cubes and Draco/ETC1S chess scene. The exact Meshy export
passed real local R2 loading, position persistence and reload, with no fallback.
Its textured explorer rendering was also visually inspected. CI results are
recorded in the PR/issue thread.
The local run used Chromium WebGL2 via ANGLE Metal on Apple M3 Pro (queried
from the renderer, not inferred from flags). Reports capture the actual WebGL
renderer; `--enable-unsafe-swiftshader` only permits the software fallback.
These are compatibility checks, not GPU performance certification.
