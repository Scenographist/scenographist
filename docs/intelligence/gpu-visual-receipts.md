# GPU device and visual receipts (SCENO-INT-14, #594)

A receipt for one render output. It records the hardware, backend, driver and workload, keeps software devices apart from physical GPUs, and states the only claims the record supports. It reuses the backend seam in `native/render/backend.ts` and the still comparator in `native/render/compare.ts`. It adds no renderer, no visual baseline and no device run.

## Run

```bash
node --import tsx --test scripts/intelligence/domain/gpu/*.test.ts
```

No external tool is needed. `compareStills` decodes with the project's own PNG reader (`native/render/png.ts`), which is not independent of the encoder in the same project. The receipt names the decoder it used.

## Files

| File | Role |
|---|---|
| `scripts/intelligence/domain/gpu/classify.mjs` | Classifies the device from its reported names: `cpu-reference`, `software`, `virtual`, `physical` or `unknown`. |
| `scripts/intelligence/domain/gpu/tolerances.mjs` | Pinned comparison thresholds, equal to `DEFAULT_TOLERANCES` (a test checks this), and the required not-run areas. |
| `scripts/intelligence/domain/gpu/receipt.ts` | Builds `scenographist.gpu-visual/2` from a `BackendSelection`, the render output and a `ComparisonRecord`. |
| `scripts/intelligence/domain/gpu/validate.mjs` | Closed check. It recomputes the device class, each metric's pass, the comparison status and every claim. |
| `scripts/intelligence/domain/gpu/verify.ts` | Checks a receipt against the images: decodes both PNGs again, recomputes every metric, and compares the commit, checker digests and kernels with what the caller trusts. Use this before treating a receipt as evidence; the closed check sees only numbers. |
| `scripts/intelligence/domain/gpu/gpu.test.ts` | Positive real and synthetic fixtures, the classifier table, and tampered receipts. |

## Claims

A receipt can make only these claims, and the validator derives each one again:

| Claim | True only when |
|---|---|
| `gpuExecution` | An observed run whose output came from a selected GPU renderer, not from a fallback. |
| `visualParity` | An observed run whose comparison was accepted under the pinned thresholds (IoU ≥ 0.98, disagreement outside a 1 px band ≤ 0.1 %, interior mean ≤ 2 levels). |
| `softwareDeviceEvidence` | GPU execution on a `software` device, with parity. |
| `physicalDeviceReported` | GPU execution on a device whose name classifies as `physical`, with complete provenance and parity. This is a self-report. |
| `physicalDeviceEvidence` | Never, in this version. It needs attestation of the device and the run, which does not exist yet (#584, #586). |

A fixture claims nothing. Its `comparison.status` still shows the result of the rehearsal.

`releaseAuthorized` is always `false`. A receipt is evidence for the owner, not a release decision.

## Device classes

The classifier lowercases names and strips spaces and punctuation before matching. This catches variants that an exact-name list misses: "CPU reference", "cpu-reference", "LLVMpipe", "Swift Shader", and SwiftShader wrapped inside an ANGLE string. Software names are checked before vendor names, so "ANGLE (Google, Vulkan (SwiftShader Device))" is software. A processor name such as "AMD EPYC 7763" or "Intel(R) Xeon(R) Platinum 8370C" is software, because drivers such as PoCL report only the processor. A processor name that also mentions its graphics ("AMD Ryzen 7 7840U w/ Radeon 780M Graphics") is `unknown`: either could have run. `physical` needs a known hardware vendor, a device name that is a graphics product (GeForce, RTX, Radeon, Arc, Adreno, an NVIDIA model number such as L4, or an Apple device on Metal) and a driver string containing a version number. Any other device from a known vendor is `unknown`, so a processor nobody listed, such as "NVIDIA Grace", is not read as a GPU. A share of an NVIDIA card, by its vGPU profile name (`A40-8Q`) or `MIG`, is `virtual`, because its timing and memory are not the card's. A new GPU family with an unfamiliar name is also `unknown` until it is added. It is the probe's self-report, not attestation: `device.selfReported` is always `true`.

Earlier finding this addresses: in the #404 check in December, a farm record whose backend was "CPU reference" passed as GPU evidence because the list matched exact names only.

Coordination note for #478: `scripts/device/evidence.mjs` uses `/SwiftShader|llvmpipe|softpipe|Software Rasterizer|Microsoft Basic Render|Mesa OffScreen/i` to recognise software renderers. That pattern does not match `lavapipe`, `Swift Shader` (with a space) or a bare `WARP`. I have not changed that file; it belongs to the device-evidence owners.

## Adversarial fixtures

- **Classifier table:** 57 names, including CPU-reference labels on a "GPU" run, llvmpipe, lavapipe, SwiftShader in ANGLE, WARP, softpipe, virgl, PoCL, empty and placeholder names, a vendor with no driver, an unknown vendor, NVIDIA, ANGLE over NVIDIA, AMD, processor names, an emulator, data-centre GPUs, and integrated graphics.
- **Observed runs on software names:** observed runs on CPU-reference, llvmpipe, SwiftShader, virgl and processor names are never even reported as physical. Editing the claim or the class afterwards is refused.
- **Builder refusals:** the builder refuses an output whose backend disagrees with the selection, and a selection that cannot produce output.
- **Tampered receipts (32, each with its own code):**
  - comparison and metrics: a loosened threshold in the record or on a metric, a flipped metric, accepted over a failing metric, a missing metric, a non-finite metric, a metric outside its possible range
  - subject and take: a candidate that is not the workload output, a comparison from another take, blocked with metrics, parity claimed over a rejection
  - kernels: a dropped or invented kernel
  - provenance and claims: a fixture with provenance, observed without provenance, physical claimed from a fixture, release authorised
  - device and execution: device not marked self-reported, a device renamed after classification, reasons that do not follow from the names, a CPU run labelled GPU, a GPU run without a renderer
  - shape: a dropped not-run area, an unknown field, a bad digest, zero frames, a short revision

`verify.ts` uses the comparator that wrote the record, so it catches altered numbers and swapped images, not a mistake in the comparator. The mask metric divides by the reference foreground and can exceed 1, so its upper limit is the pixel count.

## Not run, and why

Every receipt lists these areas, whatever it claims, and the check refuses one that omits any:
- **physical-gpu-execution:** `GPU_RENDERERS` is empty on this revision.
- **shader-validation:** `native/render` holds no shader source and this receipt compiles none. The WGSL in `scripts/backend-spike/src/` ran by hand on a software device ([backend-spike.md](../backend-spike.md)); that is not evidence for a run recorded here.
- **driver-compatibility:** no driver is exercised, and driver strings are self-reports.
- **vram-and-timing:** needs authorised hardware, under #479 and #415.
- **localised-error:** the colour metric is a mean, so a small patch with a large error can pass. A tile or maximum limit needs calibrated baselines (#477).
- **device-attestation:** names and provenance are text; nothing signs them.
- **visual-comparison:** listed when no comparison was supplied.

The observed runs in the tests are synthetic. They exercise the validator's observed path. They are not evidence that anything ran on a GPU.

## Coordination

- **#477 (visual comparisons and workload budget):** no baselines are added here; a #477 comparison can be wrapped by this receipt.
- **#478 (device runs):** see the note above.
- **#479 (GPU runner):** needs authorised hardware and spend approval; nothing here runs on a GPU.

The shared envelope is #583 (Session 01); [domain-envelopes.md](domain-envelopes.md) writes an observed CPU or software run as a `gpu.still-comparison` record. No such run exists yet, and a physical one is refused until something attests the device.

## Failure handling and rollback

- A failing or missing comparison is a valid receipt that claims no parity. A disagreeing selection and output is refused at build time.
- Rollback: revert the PR. The only shared file touched is one added line in `.github/workflows/ci.yml`. No renderer, comparator, gate or device script changes.
