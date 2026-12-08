# Measured LOD geometry — S08, roadmap 2

PR 59 already distinguished halving targets from measured LOD counts. This follow-up corrects the measurements and generation lifecycle underneath that readout.

## Measurement contract

`measureGeometry` counts indexed and non-indexed triangle ranges, material groups, shared meshes, nested transforms and active GPU instances. Transforms do not alter topology. Source statistics measure the full active scene of the exact asset key, separately from visible mounted parts and placeholder boxes. Fresh source measurements supersede older job counts; stored fallback counts require a matching current asset key. Studio can correct a previously stored instance-insensitive count.

Triangles include instance multiplicity. Attribute vertices are the position-attribute record count multiplied by instances, including unreferenced capacity; they are neither distinct spatial positions nor GPU shader invocations. Unique vertices count records per unique geometry. Geometry bytes are the union of typed-array byte ranges, including index and instance streams, deduplicating shared and interleaved buffers. They exclude JS heap, WASM workspace, textures, driver memory and GPU allocations. Draw calls describe geometry groups, excluding camera/frustum, shadow and other rendering passes. The existing per-object RGBA texture estimate is explicitly labelled as an estimate.

## Optimization contract

The previous plain GLTFLoader and normal-deleting SimplifyModifier path is replaced by independently owned models from Studio's decoder factory and an attribute-aware Meshopt worker. The installed Three.js SimplifyModifier itself already used Meshoptimizer; the defects were decoder integration, deleted normals, unconstrained error, material-group loss and resource ownership.

The simplifier is Meshoptimizer 1.1 from **three 0.187.0**, already exactly pinned with SHA-512 npm integrity in package-lock.json. Its MIT license is distributed under public/third-party. Its embedded WASM and module worker are bundled into hashed same-origin application assets. No CDN, mutable decoder URL or new production dependency is introduced.

Material partitions simplify independently with locked borders. Retained position, normal, UV, colour and tangent streams are compacted together. Existing hierarchy, transforms, GPU instances, supported PBR materials and copyright are exported. Each level targets half the source triangles again, constrained by approximate relative appearance error 0.01. Targets can be missed, and levels can be identical. This is an approximation in local mesh space, not a physical accuracy or fabrication guarantee.

Every exported GLB is decoded through the configured Studio pipeline before any upload. Its actual triangle count must match the generated scene. The result reports actual triangle/attribute counts, file/geometry bytes, source fetch/decode time, simplification/worker time, verification time and approximate error. A smaller topology may produce a larger file. No measured result is replaced with its target.

Limits: 50 MiB streamed source bytes, 48 MiB source geometry streams, 500,000 unique vertices, and 25 MiB per output upload. Static triangle meshes only. Animation, skins, morph targets, unsupported vertex streams/extensions and partial draw ranges are refused. Studio still decodes KTX2/Basis textures, but the optimizer explicitly refuses their export until texture decompression/export is supported. No silent texture loss or source mutation occurs.

## Ownership and persistence

Generation runs in one cancellable module worker shared by both Games controls. All levels are generated and verified before upload. A revision-bound scene operation attaches the completed set; it cannot overwrite a later edit. Live acknowledgement arriving before HTTP completion is supported, and query data never rolls back a newer revision. Cancellation, revision changes, scene switching and errors release owned models, decoder workers and generated geometries. No binary result buffers remain in UI state.

Preview loads use the same configured decoders and an owned cleanup callback for each viewport. They use the original source bounds and scale, so rescaling cannot hide simplification shrinkage. Native buffer-allocation instrumentation reproduced a leak in instanced-mesh cleanup; disposal now also releases per-mount instance buffers while preserving cached shared geometry/materials.

`lens-games.lodSources` binds each set to the exact source asset. Historical unbound sets and sets whose source changed are visibly unavailable for preview and omitted from engine copies/manifest with a warning. Scene geometry, materials and provenance remain unchanged. Uploaded files left unreferenced by cancellation/conflict after upload are not deleted: there is no asset-deletion API in this scope.

## Reproducible validation

Run `npm run check`, `npm run test:client`, `npm run test:worker` and `npx playwright test`. The LOD Chromium cases exercise actual assets API/R2, Games controls, worker, GLTFExporter, Studio decoder factory, preview and engine export queue, with no provider generation.

The original MIT sphere fixture contains two material partitions, shared geometry, three GPU instances plus an ordinary mesh, nested rotation, mirroring and non-uniform scaling. Independent GLB JSON/binary checks verify submitted triangle counts and retained position/normal/UV tuples. Native WebGL buffer counts return to baseline after preview changes. Two complete generations must produce identical SHA-256 files; engine copies must match those bytes. Cancellation leaves the scene revision unchanged. Replacing the source rejects stale LODs; actual Draco and a derived static version of the licensed Khronos Meshopt fixture exercise compression. The unmodified animated fixture and KTX2 export are explicitly refused.

Unit regressions cover deterministic real Meshopt WASM, attribute tuples, material borders, malformed streams, zero/shared/instanced measurements, streamed byte limits, late decoder completion, cached-instance disposal, cancellation, revision conflicts and live-acknowledgement races. Existing decoder rendering/resource regressions remain enabled. Native application/engine imports are not claimed by these browser and binary checks.

Final measured evidence and CI are recorded in the PR and roadmap issue after execution.

Primary references: [Meshoptimizer 1.1 JS API](https://github.com/zeux/meshoptimizer/blob/v1.1/js/README.md), [Three.js SimplifyModifier](https://threejs.org/docs/pages/SimplifyModifier.html), [Three.js GLTFExporter](https://threejs.org/docs/pages/GLTFExporter.html).

## Recorded local fixture measurements

The 32-passed/two-optional-skipped Chromium run on Apple M3 Pro, ANGLE Metal/WebGL 2.0, measured the following (two complete generations with identical output hashes). Counts and bytes are deterministic for this fixture/library; timing varies by device and run.

| Level | Triangles | Target | Attribute vertices | File bytes | Geometry typed-array bytes | Approximate error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Source | 3,840 | — | 4,488 | 25,632 | 24,096 | — |
| LOD 1 | 2,688 | 1,920 | 1,792 | 27,136 | 22,784 | 0.963% |
| LOD 2 | 2,688 | 960 | 1,792 | 27,136 | 22,784 | 0.963% |
| LOD 3 | 2,688 | 480 | 1,792 | 27,136 | 22,784 | 0.963% |

Source fetch was 18–19 ms; source decode 0–1 ms; LOD 1 simplification/worker completion 8–15 ms, subsequent levels 1 ms, and verification 0–1 ms. These are observed wall-clock values at millisecond display precision, not performance guarantees or peak memory measurements. Error/border constraints deliberately prevented lower targets; exported files grew despite reduced topology. All three levels were identical in this constrained example.

Local source SHA-256: `0a92228d0b66d7ed6ac0b79c29c41cf44bea7790dc98a664312ff6b7d93e5f11`; output SHA-256 for each level: `c3ed039ccbfb98de7d206ecdfafda121ed584e80e279c8badd1484499377cdcb`. The browser test emits measured evidence into the test log and attaches the complete report. It verifies repeatability within the executing environment rather than assuming bit-identical floating-point calculations across all engines and CPUs.
