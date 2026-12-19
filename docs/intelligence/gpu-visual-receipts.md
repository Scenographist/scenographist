# GPU device and visual receipts (SCENO-INT-14, #594)

A receipt for one render output. It records the hardware, backend, driver and workload, keeps software devices apart from physical GPUs, and states the only claims the record supports. It reuses the backend seam in `native/render/backend.ts` and the still comparator in `native/render/compare.ts`. It adds no renderer, no visual baseline and no device run.

## Run

```bash
node --import tsx --test scripts/intelligence/domain/gpu/*.test.ts
```

The real-render test needs `ffmpeg` and `ffprobe`, because `compareStills` decodes with them. Without them that one test is skipped and says why. Every other test runs.

## Files

| File | Role |
|---|---|
| `scripts/intelligence/domain/gpu/classify.mjs` | Classifies the device from its reported names: `cpu-reference`, `software`, `virtual`, `physical` or `unknown`. |
| `scripts/intelligence/domain/gpu/tolerances.mjs` | Pinned comparison thresholds, equal to `DEFAULT_TOLERANCES` (a test checks this), and the required not-run areas. |
| `scripts/intelligence/domain/gpu/receipt.ts` | Builds `scenographist.gpu-visual/1` from a `BackendSelection`, the render output and a `ComparisonRecord`. |
| `scripts/intelligence/domain/gpu/validate.mjs` | Closed check. It recomputes the device class, each metric's pass, the comparison status and every claim. |
| `scripts/intelligence/domain/gpu/gpu.test.ts` | Positive real and synthetic fixtures, the classifier table, and tampered receipts. |

## Claims

A receipt can make only these claims, and the validator derives each one again:

| Claim | True only when |
|---|---|
| `gpuExecution` | The output came from a GPU renderer that was selected, not from a fallback. |
| `visualParity` | The comparison was accepted under the pinned thresholds (IoU ≥ 0.98, disagreement outside a 1 px band ≤ 0.1 %, interior mean ≤ 2 levels). |
| `softwareDeviceEvidence` | GPU execution on a `software` device, with parity. |
| `physicalDeviceEvidence` | GPU execution on a `physical` device, `observation: observed` with complete provenance (runner, run ID, a real zoned timestamp, collector and approval reference), and parity. |

`releaseAuthorized` is always `false`. A receipt is evidence for the owner, not a release decision.

## Device classes

The classifier lowercases names and strips spaces and punctuation before matching. This catches variants that an exact-name list misses: "CPU reference", "cpu-reference", "LLVMpipe", "Swift Shader", and SwiftShader wrapped inside an ANGLE string. Software names are checked before vendor names, so "ANGLE (Google, Vulkan (SwiftShader Device))" is software. `physical` needs a known hardware vendor in the adapter or device name and a driver string containing a version number. It is the probe's self-report, not attestation: `device.selfReported` is always `true`.

Earlier finding this addresses: in the #404 check in December, a farm record whose backend was "CPU reference" passed as GPU evidence because the list matched exact names only.

Coordination note for #478: `scripts/device/evidence.mjs` uses `/SwiftShader|llvmpipe|softpipe|Software Rasterizer|Microsoft Basic Render|Mesa OffScreen/i` to recognise software renderers. That pattern does not match `lavapipe`, `Swift Shader` (with a space) or a bare `WARP`. I have not changed that file; it belongs to the device-evidence owners.

## Adversarial fixtures

- **Classifier table:** 20 names, including CPU-reference labels on a "GPU" run, llvmpipe, lavapipe, SwiftShader in ANGLE, WARP, softpipe, virgl, empty and placeholder names, a vendor with no driver, an unknown vendor, NVIDIA, ANGLE over NVIDIA and AMD.
- **Observed runs on software names:** observed runs on CPU-reference, llvmpipe, SwiftShader and virgl names never claim physical evidence. Editing the claim or the class afterwards is refused.
- **Builder refusals:** the builder refuses an output whose backend disagrees with the selection, and a selection that cannot produce output.
- **Tampered receipts (25, each with its own code):**
  - comparison and metrics: a loosened threshold in the record or on a metric, a flipped metric, accepted over a failing metric, a missing metric, a non-finite metric
  - subject and take: a candidate that is not the workload output, a comparison from another take, blocked with metrics, parity claimed over a rejection
  - kernels: a dropped or invented kernel
  - provenance and claims: a fixture with provenance, observed without provenance, physical claimed from a fixture, release authorised
  - device and execution: device not marked self-reported, a device renamed after classification, a CPU run labelled GPU, a GPU run without a renderer
  - shape: a dropped not-run area, an unknown field, a bad digest, zero frames, a short revision

## Not run, and why

Every receipt that does not prove physical evidence lists these areas, and the check refuses one that omits any:
- **physical-gpu-execution:** `GPU_RENDERERS` is empty on this revision.
- **shader-validation:** there is no shader or kernel source to validate.
- **driver-compatibility:** no driver is exercised, and driver strings are self-reports.
- **vram-and-timing:** needs authorised hardware, under #479 and #415.
- **visual-comparison:** listed when no comparison was supplied.

The only physical-GPU positive in the tests is synthetic. It exercises the validator's observed path. It is not evidence that anything ran on a GPU.

## Coordination

- **#477 (visual comparisons and workload budget):** no baselines are added here; a #477 comparison can be wrapped by this receipt.
- **#478 (device runs):** see the note above.
- **#479 (GPU runner):** needs authorised hardware and spend approval; nothing here runs on a GPU.

The shared envelope is #583 (Session 01). This is the per-domain payload only. Session 07's needs are posted on #583.

## Failure handling and rollback

- A failing or missing comparison is a valid receipt that claims no parity. A disagreeing selection and output is refused at build time.
- Rollback: revert the PR. The only shared file touched is one added line in `.github/workflows/ci.yml`. No renderer, comparator, gate or device script changes.
