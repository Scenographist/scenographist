# Provider decisions — 9 December 2026

> **Historical notice (22 December 2026, #440).** This page asks the owner for decisions
> about RunPod Serverless, Tripo and Zoo. Decision D1 in the register of #439 rules out
> hosted model, CAD and generation services. Those requests are superseded and need no
> answer. Renting raw GPU machines is a separate approval (D2a, D2b).

Refs #31, #32, #41. Audit baseline: main
`dcd087ef4e380bd20017e3cbf2245442db17433e`, default branch of
`https://github.com/Scenographist/scenographist.git`. The existing reconstruction,
segmentation, part renderer, bounded CAD and shared job safeguards are merged.
No active PR duplicates these provider implementations. This is a decision and
evidence update, not authorization to spend, accept terms or activate providers.

## Decision table

| Issue | Existing implementation / decision | Authorized next tests now | Exact owner inputs before activation or a paid test |
| --- | --- | --- | --- |
| #31 — SAM 3D | Preserve the RunPod queue adapter, contract-v2 GPU worker, separate model environments, signed job grants and visual-only independent objects. **No exact CUDA host is approved in the issue record.** RunPod remains the implemented candidate. Register is unconfirmed and product price absent | Hash-locked CPU tests, mocked Worker grants/pose/output tests, static installation/source checks; no checkpoint download or host job | Approved provider/endpoint and compatible GPU SKU (at least 32 GiB), region, driver, rate/billing units, storage/idle policy, concurrency and spend cap; access approval/receipts for both exact checkpoints; successful candidate and locked CUDA rebuild plus image digest; real-output/quality/performance evidence; private endpoint/key/origin configuration; measured product quote and explicit activation approval |
| #32 — segmentation | Preserve **Tripo** and its existing owner-confirmed register row. Hunyuan stays blocked. Basic provider charge is **$0.40/task = 40 provider credits**, not an approved product quote. The proposed **20 Scenographist credits** is still a decision, and the production row remains absent | Existing GLB corpus, ownership, stable IDs/materials, visual-only descendants, cancel/retry/stale-result and actual local renderer fixtures. An owned already-produced result can be validated offline when legitimately supplied | Approve or change the product credits/latency-estimate policy and complete-workflow budget; confirm applicable paid API account/data terms; configure credentials privately; supply an owned original GLB with known dimensions and permitted original task/result/metadata, or authorize a bounded real segmentation job |
| #41 — custom CAD | Preserve template STEP and the shipped restricted parametric JSON/rectangular STEP path. Zoo remains without a Worker adapter/runtime. **No verified complete account quote or customer-facing permission**; do not infer either from output ownership | Strict schema/limits, analytic dimensions/volumes, owner-only API tests and independent STEP readback with rejected controls. No hosted KCL execution | Approve the operation/product scope; choose the existing restricted path, a sandboxed kernel extension, or a bounded Zoo copilot→KCL→execution→STEP integration; confirm product/data rights and account billing; pin/verify the executable runtime/protocol; provide private credentials and an explicit full-workflow job/time/spend ceiling |

The owner inputs are decisions and private configuration, not requests to paste
keys, signed URLs, checkpoint files or private images into public issues.

## #31 — exact evidence still owed

| Artifact | Required identity / proof | Status |
| --- | --- | --- |
| SAM 3D source / checkpoint | Source `f91db411c50efee93d8db7aeb323885650f6f722`; `facebook/sam-3d-objects` checkpoint `2e73555018d2741ccd486e56c24fac41155a1dc6` | Pins retained; public metadata re-read at the exact revision reports manual gate / custom licence. Owner permission and downloaded-byte provenance are not established |
| SAM 3 source / checkpoint | Source `31cb7e624e4fe95301b1be1d4e809111593d2e45`; `facebook/sam3` checkpoint `3c879f39826c281e95690f02c7821c4de09afae7` | Same boundary; no gated files requested |
| CUDA installation | Linux/amd64 build using the Dockerfile's digest-pinned bases; separate reconstruction cu121/Torch2.5.1 and segmentation cu128/Torch2.10 stacks | No successful real candidate/locked GPU build receipt. The runbook excludes Blackwell for these pins; VRAM alone does not select a compatible host |
| Complete approved lock | `sam3d.constraints`, `sam3.constraints`, `sam3d.freeze`, `sam3.freeze`, `sam3d.conda-explicit.txt`, `sam3.conda-explicit.txt`; record build, owner review, verify rebuild, tested image digest | All six real installation artifacts still owed; CPU hash lock and static BuildKit are not substitutes |
| Checkpoint inventory | Both complete snapshots, upstream revision receipts, offline dependencies, read-only mount and verified model manifest | A manifest validates supplied bytes, not their source or access permission |
| Real output | Permitted photo and object masks; original per-object GLB/optional PLY, file hashes, poses/metric calibration, materials/texture review, independently editable visual-only hierarchy | CPU-contract fixture is synthetic, not recorded GPU inference |
| Measurement / cost | Cold start and queue delay separately; stage latency, GPU/driver/VRAM identity, utilization/peak memory, mask/pixel hashes, seed and pinned image; rate, retries, idle/storage policy and owner-approved quote | None measured here; the benchmark's inference elapsed time excludes startup and endpoint queueing |

This audit host is macOS ARM64 with neither Docker nor `nvidia-smi` commands.
That does not establish whether another owner-controlled GPU exists. An
approved host must first run the existing record/verify and model-load steps
in [the deployment runbook](../gpu/sam3d/README.md), then a specifically approved
job. Repeats and optimization experiments need to fit the approved budget.
Preserve the private photo, masks and full records privately; publish sanitized
results only. [Performance experiments](../gpu/sam3d/PERFORMANCE.md) remain
proposals, not measured speedups.

Primary sources: pinned [SAM 3D licence](https://github.com/facebookresearch/sam-3d-objects/blob/f91db411c50efee93d8db7aeb323885650f6f722/LICENSE),
[SAM 3 licence](https://github.com/facebookresearch/sam3/blob/31cb7e624e4fe95301b1be1d4e809111593d2e45/LICENSE),
[SAM 3D checkpoint metadata](https://huggingface.co/api/models/facebook/sam-3d-objects/revision/2e73555018d2741ccd486e56c24fac41155a1dc6),
[SAM 3 checkpoint metadata](https://huggingface.co/api/models/facebook/sam3/revision/3c879f39826c281e95690f02c7821c4de09afae7),
[RunPod request/policy contract](https://docs.runpod.io/serverless/endpoints/send-requests).
Public SAM licence review does not accept the gated account terms for the owner.

## #32 — provider charge, product quote and actual task are separate

Current [segmentation documentation](https://developers.tripo3d.ai/en/docs/mesh-segment)
specifies `/v3/mesh/segment`, model `v2.0-20260430`; it accepts a recent task ID,
file token or URL. Legacy v1 is retired. The existing upload→import path is not
replaced just because direct file tokens are supported. Provider input limit is
150 MB; Scenographist's existing 50 MiB input / 100 MiB output limits remain.
[Pricing](https://developers.tripo3d.ai/en/pricing) distinguishes basic $0.40
segmentation from Smart Segmentation and part completion.
[Billing](https://developers.tripo3d.ai/en/docs/billing) retains
`credits_consumed` and adds `cost_amount`/`currency`; provider accounting never
becomes the product-credit quote. No complete import/retry cost is assumed from
the basic segmentation price.

The [current Tripo terms](https://www.tripo3d.ai/terms) describe paid
entitlements and automated workflows. Existing owner approval is preserved;
reading the public text is not acceptance of an account/order form. The
[Hunyuan licence](https://github.com/Tencent-Hunyuan/Hunyuan3D-Part/blob/main/LICENSE)
still excludes EU/UK/South Korea, including use/display of outputs outside its
territory. No ineligible fallback or geographic workaround is introduced.

For an authorized existing result, retain task/model/version, source ownership,
creation/expiry metadata, original GLB and accounting privately. Check semantic
part quality, labels, hierarchy, materials, visual-only descendants and editable
isolate/explode/reopen behavior against the owned source. External import can
normalize geometry: record `normalize_scale` and `normalize_translation` when
returned by [Import Model](https://developers.tripo3d.ai/en/docs/models-import),
and verify dimensions/placement rather than assuming original metre coordinates.
CDN expiry, unavailable files or missing permission remain real blockers.
An already-running provider task may still have incurred cost despite local
cancellation; provider billing documentation is not a measured refund receipt.

## #41 — current Zoo contract and bounded proposal

The [15 April terms](https://zoo.dev/terms-and-conditions), especially §§3/7,
still require an owner decision about customer-facing service use and the
licence to process/train on customer material, including plan-dependent opt-out.
Input/output ownership is conditional and does not itself approve this SaaS use.
Do not accept terms or upload customer material on the owner's behalf.

### Price verification limit

On 9 December, a scrape of the [pricing page](https://zoo.dev/api-pricing) displayed
`$0.0083/s`. A fresh direct HTTP response at 07:39:37 UTC and an independent
reading instead displayed generic usage-based pricing with no numeric rate.
The direct HTML SHA-256 was
`ed7e2cab8eedaf100bda000856a6cc7262efea0993d9abb41a511738ec7e0e15`.
These conflicting observations do **not** verify an account rate. Obtain a
dated owner account/order-form quote with included usage, discounts and the
charging units for the complete workflow. The [billing list](https://zoo.dev/docs/developer-tools/api/billing)
and OpenAPI identify both copilot and modeling WebSockets as usage-based.
No fixed product price, free-session assumption or spend approval is inferred.

### Creation, execution and export are distinct

The [official OpenAPI at `c7479dd`](https://github.com/KittyCAD/kittycad.ts/blob/c7479dd19714c5574f444465e96eb113ed656d9a/spec.json)
describes `GET /ws/ml/copilot` returning KCL, with heartbeat/replay handling.
Its description points to `exec_kcl_project`, but that discriminator is absent
from this version's `ModelingCmd` schema. Do not invent a payload from the
description. A verified SDK/runtime or vendor-confirmed protocol is needed.
`export3d` and STEP are described; provider export defaults (metres, Z-up,
AP242) differ from the existing local writer's explicit mm/X-Z-Y/AP214 contract.
Calibration and independent readback remain mandatory.

There is a documented [CLI KCL-to-STEP path](https://zoo.dev/docs/cli/manual/zoo_kcl_export):
`zoo kcl export --output-format=step <reviewed.kcl> <output-dir>`.
It was **not executed** here and is not an offline/free operation claim.
`--allow-errors` must stay off. REST file conversion does not execute KCL;
`POST /user/text-to-cad/{id}` is feedback, not creation.
Generic `POST /execution/jobs` requires the `execution_jobs` feature and pinned
runtime/compute identifiers; it does not establish a text-to-CAD endpoint or
an available KCL runtime for this account.

Bounded recommendation: keep the existing [strict parametric specification](custom-cad.md)
as the common contract. Extend operations only after scope approval and analytic
fixtures. If Zoo is selected, begin with one reviewed, dimensioned reference
part, bounded project files, explicit units, operation/time/output limits and
an allowlisted pinned CLI/SDK runtime. A Worker/DO can orchestrate jobs; a native
CLI cannot be assumed to run inside a Worker. Reject unrestricted generated
Python/shell, arbitrary imports, filesystem access and unbounded generated
programs. A sandboxed CadQuery/build123d interpreter is the alternative for
approved kernel operations, not a replacement CAD platform. Verify STEP with
the existing independent contract; preserve visual-only generated provenance
and require dimensional review. Neither B-rep validity nor an AI output is
structural certification or automatic fabrication approval.

## Fresh local checks and boundaries

- Python 3.11 with `--require-hashes -r gpu/sam3d/requirements-cpu.lock`:
  **37 CPU tests passed**. An initial system Python run lacked dependencies;
  it is not a successful test or GPU result.
- Focused SAM/segmentation/GLB/CAD/build-sheet/provider Worker suites:
  **124 passed**. Related four client suites: **28 passed**.
- All four TypeScript targets and **70 deployment checks passed**.
- Existing eight authored custom-part fixtures generated with zero provider
  calls; OpenCascade 7.9.3.1.1 passed their STEP readback and rejected the
  volume/dimension/placement/missing-file negative controls.
- CPU fixtures, local renderer tests and native readback do not satisfy real
  reconstruction, semantic quality, account permissions, paid billing or host
  readiness. No provider/register/price-table or migration change is made.

See the separate issue updates for current CI and exact check commands. Keep
all three issues open for the owner-controlled decisions and real evidence.
