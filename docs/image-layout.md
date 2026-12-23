# Image to editable blockout (#22, Deliverable 1)

**Stated limit:** the result is a draft layout from one image, not measured space.

- `shared/image-layout.ts`: the product's own result shape. Each object has an id, centre, size, rotation (degrees) and optional confidence and label, in layout units; `scale` gives metres per unit. A result that does not match fails the job.
- `worker/services/imageLayout.ts` (pure): each object becomes an `add` of a grey `box` in group `set`, with the scale applied, and is checked with `applyOps` + `validateScene`. Objects outside the bounds are refused; overlaps are flagged (applying an overlapping pair is refused as one batch).
- `POST /api/scenes/:id/image-layouts {assetKey, scale?}`: strict body, 401/404/400 as for other scene routes, the key must be the caller's PNG, JPEG or WebP upload, `RL_GENERATION`. With no adapter registered it returns **503 not configured** and creates no job.
- `GET /api/scenes/:id/image-layouts/:jobId`: the proposal (per object: size, position, state ok/flagged/refused, violations). Writes nothing.
- `POST /api/scenes/:id/image-layouts/:jobId/apply {baseRevision, objectIds}`: the server rebuilds the operations from the stored result and writes them as one batch with origin `model-proposed` (so every object is "visual only") and log source `image-layout:<jobId>`. The client sends no geometry or provenance. Discard is client-only.
- **Lock rule (#7):** Apply on a structure-locked scene is refused with 422 and a `structure-locked` violation, and nothing is written. The route checks this because #7 does not lock-check `add`, and a layout from an image proposes set structure.
- **Jobs (#9):** Start calls `insertJob` with `kind: "image_layout"` (`ImageLayoutMessage` in `worker/queue.ts`: `sceneId`, `request {assetKey, scale}`, `referenceKey`). The provider is the first adapter registered for the kind (`adaptersForKind`), and `quoteJob` checks its register row and secret, so a refusal writes nothing. The GenerationJob DO stores the JSON result in R2 and lists its key in `output_keys`. `loadLayoutJob` reads the row and that JSON, and the scale from `request_json`. A result that fails the schema marks the row `failed`.
- **No migration:** `generation_jobs.kind` is TEXT with no CHECK, so `image_layout` (and `segmentation` for #23) need no schema change.
- **Cost line:** `GET /api/scenes/:id/image-layouts/estimate` returns `{configured, price, unit}`. There is no `image_layout` row in `worker/services/pricing.ts`, so `price` is null, the client shows "Estimate unavailable", and the job is stored with `cost_credits` null.
- **Deliverable 2 (#31): SAM 3D Objects on our own GPU worker.** See "SAM 3D host" below.
- Client: `FromImage` (client/src/components/studio/from-image.tsx), registered as a Blockout panel by `registerFromImagePanel()`. It reads the estimate route for the cost line and shows the 503 as a failed state saying nothing was run or charged.

## Offline scale anchor (#31)

`POST /api/scenes/:id/calibrated-layout/preview` accepts an owned project photo, a calibrated camera, and floor outlines. Supply `scale` with an anchor ID, two `points` in photo pixels, and the known floor distance `distanceM` in metres. Both points must be visible on the same floor plane. The fitter projects them onto that plane, then divides the known distance by the span in camera units. The preview reports the derived `fit.metresPerUnit`. Existing callers can still supply `metresPerUnit` directly.

Use `scale: null` when scale is unknown. Points outside the photo, rays that miss the floor, coincident points, and scales outside the supported range produce a refusal without an Apply digest. Height remains a separate estimate. A valid preview can be applied with the same calibration, selected object IDs, preview digest and scene revision. Editing the anchor requires a fresh preview. Saved geometry retains its visual-only provenance and includes the source photo's file ID in its notes.

## SAM 3D host (#31)

### Pieces
- **Adapter.** `sam3dLayout` in `worker/services/sam3d.ts` has kind `image_layout` and provider `sam3d`. It is registered with the other adapters and uses the same queue, job row, poller, retry (`POST /api/jobs/:id/retry`) and price table.
- **Host.** `gpu/sam3d` holds a RunPod Serverless handler and its Dockerfile. The handler runs SAM 3 to find objects, then SAM 3D Objects to build one mesh per object.
  - The Worker calls it with `POST {SAM3D_ENDPOINT}/run`, `GET /status/:id` and `POST /cancel/:id`, sending `Authorization: Bearer SAM3D_API_KEY`.
- **Choosing the host.** The start route uses the first `image_layout` adapter whose secret, endpoint and `PUBLIC_ORIGIN` are all set (`layoutHost`). With none, it answers 503 "not configured". While the `sam3d` register row is unconfirmed, `quoteJob` refuses with 503 "not cleared". Either way, nothing is written and nothing is sent.

### Files never need R2 credentials
- The queue signs two URLs per job, using `worker/lib/hostUrls.ts` (HMAC with SESSION_SECRET and a purpose label). Both expire after 2 hours:
  - `GET /api/host-files/<token>` reads the one input image;
  - `PUT /api/host-files/<token>/<name>` writes into `users/{userId}/layouts/{jobId}/` only.
- Upload rules:
  - names must match `[A-Za-z0-9_-]{1,60}.(glb|ply)`;
  - `Content-Length` is required;
  - at most 100 MB, streamed to R2;
  - an existing file is never overwritten.
- These routes are authenticated by the token alone. A session cookie is neither needed nor accepted in its place.
- The RunPod key is sent only as a header, never in the job input.

### Result
The host returns contract 2: per object `{id, label, confidence, glb, ply?, rotation_wxyz, translation, extent}`, in camera space (OpenCV: y down, z forward). `hostToLayout` then:
1. turns camera space into scene space (a half turn about x);
2. rests the lowest object on the floor and centres the footprint;
3. converts rotation to the viewport's ZYX Euler degrees;
4. attaches `assetKey` (GLB) and `splatKey` (PLY) to each object;
5. validates the result against the layout schema.

The GenerationJob object stores the layout JSON as `layout.json`. It records the uploaded files as outputs only if they exist under the job's folder. Contract errors, missing uploads, or a host `FAILED`/`TIMED_OUT` all fail the job.

### Proposal and apply
- A result whose file keys leave the job's folder is refused.
- A proposal row shows "3D mesh" when the object has one.
- Apply adds the object with `asset` set to its GLB and status `draft`. Its provenance is **visual only** (origin `model-proposed`).
- The Worker's own `assetKey` check runs as well.

### Cancel
`POST /api/scenes/:id/image-layouts/:jobId/cancel` fails the row with "Cancelled", stops the poller and asks the host to cancel. A host job that already started may still be billed by RunPod.

### Price
There is no production SAM 3D price row. Cost remains unavailable and start
returns 503 before inserting a job until measured GPU pricing is approved.
Use the offline calculator and hardware acceptance record in
[gpu/sam3d/README.md](../gpu/sam3d/README.md); do not substitute guessed rates.

### Tests
- `worker/test/sam3d.test.ts` covers:
  - pose conversion on a fixture;
  - the host contract;
  - signed URL forgery, expiry and method;
  - upload limits;
  - not configured and not cleared;
  - the full run, from price through host, uploads, proposal and apply;
  - contract and upload failures;
  - a host failure and a busy host;
  - cancel.
- `client/src/components/studio/from-image-sam3d.test.tsx` covers the client.
- `gpu/sam3d/test_*.py` are CPU tests with the model faked.

### Blocked on the owner

> **Historical notice (22 December 2026, #440).** These steps are superseded. Decision D1
> in the register of #439 rules out hosted model, CAD and generation services. Do not set
> up RunPod Serverless or its secrets. #31 moves this work to the Scenographist-operated
> node agent (#388), and third-party weights wait for decision D6.
- Accept the gated checkpoints on Hugging Face.
- Choose and pay for the GPU host (RunPod Serverless is recommended; see docs/providers.md, "GPU hosts").
- Build and deploy the image.
- Set `SAM3D_ENDPOINT`, `SAM3D_API_KEY` and `PUBLIC_ORIGIN`.
- Confirm the `sam3d` register row.
- Re-price from measured GPU seconds.

Until all of that is done, production answers 503 and spends nothing.

## Engineering hardening follow-up

The handler uses separately pinned SAM 3 and SAM 3D environments, validated
source interfaces and corrected PyTorch3D/native-GLB/OpenCV/scene transforms.
Signed grants are active-job scoped; uploads validate bounded headers and
SHA-256 and use atomic create-only R2 writes. Cancelled jobs cannot be revived
by late submission/completion responses. Unknown submission outcomes are not
automatically paid again. See the [deployment runbook](../gpu/sam3d/README.md)
and [work ledger](sam3d-work-ledger.md). No GPU build/inference is claimed.
