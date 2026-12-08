# SAM 3D performance experiments

These are bounded experiments for an **already authorized** GPU host, not
measured improvements. Keep the provider disabled until checkpoint permission,
CUDA build, quality review and owner pricing approval are complete. Reuse the
pinned two-environment deployment; do not merge the incompatible Torch stacks.

| Area | Current implementation | Experiment and acceptance evidence |
| --- | --- | --- |
| Model caching | Reconstruction is cached across objects in one image. It is released before the next SAM3 segmentation process to avoid simultaneous model residency. | Compare cold and second-image jobs with the same pinned image/seed. Measure model-load phases, wall time and peak VRAM before retaining either model across images. Never assume free warm workers. |
| Cold start | Immutable image/base pins, read-only offline checkpoint mount; no gated downloads during build/start. | Compare owner-approved volume/image-cache placement. Record deployment image digest, download/install receipts and startup-to-ready latency; include idle/storage policy in cost. |
| VRAM | Sequential segmentation then reconstruction; optional PLY constructed lazily only when requested. | Profile 1/4/12 objects, high-resolution references and optional PLY. Deep-copying Gaussian data can increase peak memory; change it only after proving the original output remains unchanged and measuring the result. |
| Preprocessing | EXIF transpose, RGB conversion, pixel/file limits; upstream SAM3 resize1008. | Compare declared downsample sizes on the same masks/objects, preserving image-to-mask alignment. Record decoded-pixel hashes and dimensions. Assess small-object loss, scale/pose and visual quality; no silent quality-changing resize. |
| Object batching | Each mask is reconstructed separately using the documented single-image/single-mask interface. | SAM3 exposes image batching, but it does not establish SAM3D per-mask batch compatibility. Keep sequential reconstruction until a pinned batch contract and VRAM result are demonstrated. |
| Mesh compression | Uncompressed GLB is emitted; Studio already supports Draco/Meshopt/KTX2 imports. | Offline postprocess a copy with a pinned tool; compare geometry bounds, transforms, normals, materials/textures, decode time and bytes. Preserve original output/provenance; compression is not semantic segmentation. |
| Parallel inference | One job per worker, one reconstruction at a time. | Increasing concurrency requires measured combined model/activation VRAM and cancellation/timeout tests. Do not enable it based on CUDA availability alone. |
| Intermediate caching | No cross-job image/mask/output cache. | A future cache key must include owner scope, decoded image+mask hashes, source/checkpoint revisions, seed and preprocessing settings. Never reuse signed URLs, cross user boundaries or retain private images without an explicit policy. |

Run `benchmark.py` only with an owner-approved job on the approved host. Version2
reports stage timings, decoded RGB pixel hash/dimensions, per-mask hashes/shape/
area/score, package/runtime metadata, source pins, output hashes and the GPU
preflight identity. The pixel hash identifies decoded RGB pixels, not original
file bytes. Masks are identified by index rather than potentially private
object labels. The report does not contain input/upload URLs, auth tokens or
exception messages. Treat hashes and reports as private project data.

`gpu.csv` samples utilization and memory once per second; short spikes may be
missed. Record container digest, driver, GPU SKU, total VRAM, host billing units,
cold/warm status and queue delay separately. The recorder's inference elapsed
time excludes endpoint queueing and initial container startup. A successful
preflight proves availability/model manifests, not reconstruction quality.

Use two identical seeds for repeatability checks and varied seeds for quality
variation. Compare analytic CPU fixtures only as contract regressions; they do
not measure GPU latency or model quality. No benchmark was executed by this
change. All optimization decisions remain pending real hardware evidence.

Primary pinned inference contracts are linked in [SOURCES.md](SOURCES.md):
SAM3 `Sam3Processor.set_image`/`set_text_prompt`/`set_image_batch` and SAM3D
`Inference(config_file, compile=False)(image, mask, seed=...)`. Installation and
licence gates remain in the [deployment runbook](README.md).
