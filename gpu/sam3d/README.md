# SAM 3D / RunPod deployment runbook (#31)

This extends PR #50's existing provider/worker. It is **not deployed or GPU
validated**. Source interfaces and deterministic CPU behavior are verified;
CUDA build, full GPU lock, checkpoint load and reconstruction quality need an
owner-controlled Linux/GPU environment. No paid infrastructure or gated model
access was used for the engineering checks. See [SOURCES.md](SOURCES.md).

## 1. Owner permissions and artifacts

The owner must review/accept both checkpoint gates directly, then obtain access
for `facebook/sam3` and `facebook/sam-3d-objects`. The provider register remains
unconfirmed. Do not enable it just because the source code or CPU tests work.
Keep licences with redistributed code/containers. Do not put Hugging Face or
RunPod keys in Docker arguments, layers, logs, fixtures or issue comments.

On the owner's already-authorized machine, download the exact checkpoint
revisions from pins.json. These commands do not accept terms; they require
existing owner-granted access. Configure the owner's HF credentials through
their normal login/key store, not command arguments or committed files.

```sh
hf download facebook/sam3 --revision 3c879f39826c281e95690f02c7821c4de09afae7 --local-dir models/sam3
hf download facebook/sam-3d-objects --revision 2e73555018d2741ccd486e56c24fac41155a1dc6 --local-dir models/sam3d
python gpu/sam3d/model-manifest.py models
```

Expected paths: `models/sam3/sam3.pt` and
`models/sam3d/checkpoints/pipeline.yaml`. Preserve the whole SAM 3D snapshot,
not just its top-level YAML. Retain download receipts proving the revision;
the manifest hashes files but does not authenticate their source. Any external
backbone assets referenced by the pipeline must also be owner-prepared offline;
the first model-load diagnostic is the acceptance check for completeness.
Mount models read-only. The image never downloads gated weights during build.
The manifest inventories every non-cache file in both model directories; extra,
missing or changed files fail preflight. Materialize symlinks before generating
it, including directory links, so checkpoint files cannot escape the inventory.
`SAM3_CHECKPOINT` and `SAM3D_CONFIG` must resolve to files in that inventory.
When using a custom model root, update these paths together. Manifests verify
owner-supplied bytes; they do not independently authenticate download receipts.

## 2. Reproducible candidate build

A Docker-capable Linux/amd64 builder is required. Use an authorized NVIDIA host
if the pinned PyTorch3D/Flash Attention extensions require a live GPU to build.
The source pins and official base-image manifest digests are in the repository.
SAM 3D uses its own pinned upstream conda environment plus Torch 2.5.1/cu121;
SAM 3 uses Python 3.12 and Torch 2.10/cu128 in a separate process. Its
incompatible timm/ftfy constraints cannot silently upgrade the reconstruction
stack. Segmentation exits before reconstruction; the previous job's cached
reconstruction model is released before segmenting the next image.

```sh
docker build --platform linux/amd64 --progress plain \
  --build-arg LOCK_MODE=record -t scenographist-sam3d:candidate gpu/sam3d
container=$(docker create scenographist-sam3d:candidate)
docker cp "$container:/app/build-records" ./sam3d-build-records
docker rm "$container"
```

The candidate build checks installed dependencies and records full freezes,
constraints, source pins, SHA-256 conda explicit locks and both SAM licences. Preserve
build logs privately; do not call this a verified lock/build before it passes.
After successful build and hardware review, copy the `.constraints`, `.freeze` and
`.conda-explicit.txt` files for both environments into `gpu/sam3d/locks/`
(six files), then rebuild:

```sh
docker build --platform linux/amd64 --build-arg LOCK_MODE=verify \
  -t scenographist-sam3d:locked gpu/sam3d
```

Verify mode checks all six approvals before fetching/installing dependencies,
creates both conda environments from their approved explicit artifact URLs, then
constrains pip resolution and compares the installed pip freeze **and** conda
package URLs/checksums against the approvals. It fails if either drifts. The
recorder uses the pinned micromamba's `list --explicit --sha256 --no-pip`, removes
its known banner and adds the required `@EXPLICIT` marker. Missing archive
SHA-256 values fail recording; do not fabricate or substitute hashes. Credential
or query-bearing URLs are refused before either transcript is written.
Editable/VCS packages still follow the pinned sources and must match the actual
approved freeze. This does not claim bit-identical compiler output or offline
availability of every package; a successful real CUDA rebuild is still required. Deploy the tested resulting image **digest**, not a
mutable tag. The checked-in CPU lock already contains all dependency hashes;
the approved GPU lock remains a real-build artifact, not fabricated evidence.
System apt packages are recorded by the base/build provenance, not a claim of
bit-for-bit image reproducibility across future apt repository changes.

## 3. Local tests and diagnostics

```sh
python3.11 -m venv .venv-sam3d
.venv-sam3d/bin/pip install --require-hashes -r gpu/sam3d/requirements-cpu.lock
.venv-sam3d/bin/python -m unittest discover -s gpu/sam3d -v
```

CPU tests use real authored GLB bytes and synthetic output-shaped fixtures.
`fixtures/cpu-contract.json` records a CPU fixture; it is not recorded GPU
inference or a reconstruction-quality benchmark. To recheck upstream source
interfaces without importing models:

```sh
python gpu/sam3d/verify-upstream.py --sam3 /path/to/pinned/sam3 --sam3d /path/to/pinned/sam-3d-objects
```

On an already-authorized GPU host, mount `/models` and run:

```sh
docker run --rm --gpus all -v "$PWD/models:/models:ro" \
  scenographist-sam3d:locked python diagnostics.py --gpu --load-models
```

Checks include model revision/checksum manifests, CUDA availability and VRAM,
package consistency, and actual construction of both offline model stacks.
RunPod startup runs these readiness checks before accepting work. A successful
check means models load; it does not mean reconstruction quality is approved.
No Docker daemon or compatible NVIDIA/CUDA GPU was available in this
engineering session, so these checks remain unrun. The local Apple Metal GPU
is not a supported substitute for these pinned CUDA stacks. The pinned cu121 reconstruction stack excludes Blackwell.

## 4. RunPod endpoint (owner action)

Create a **queue-based** endpoint only after permission and budget approval.
Use the locked image digest and read-only models volume, minimum workers zero,
maximum workers one initially, and one job at a time per worker. Choose at
least 32 GiB VRAM; validate the actual peak before accepting a GPU SKU.
Startup/model-loading time is billable according to the selected host policy;
idle/storage/volume charges must be reviewed separately. No rates are assumed.

The host contract is version **2**: correct GLB-local poses, checksummed uploads
and active-job grants. Upgrade the Worker and GPU image together; old hosts
fail explicitly rather than silently using the wrong pose convention. Existing
stored layout JSON remains compatible. Prior ephemeral file grants are revoked
by the tightened scope; any owner-approved retry must obtain fresh URLs.

The adapter uses `POST /run`, `GET /status/:id`, `POST /cancel/:id`. Each call
has a 20-second request timeout. Requests carry execution timeout 20 minutes
and total TTL 30 minutes (queue + execution), inside the existing poll budget
and two-hour signed-file lifetime. The handler checks a matching cooperative
deadline between stages; RunPod must enforce the hard bound during CUDA work.
The endpoint settings must permit those policies. Unknown `/run` outcomes are
not automatically resubmitted; inspect RunPod jobs before manually retrying.
A persisted five-minute watchdog settles a submission interrupted before the
provider id was recorded. Do not use `/retry` on the host with expired grants;
the app retry creates a fresh job and fresh grants after owner review.

Set Worker secrets `SAM3D_API_KEY`, `SAM3D_ENDPOINT` and the HTTPS origin
`PUBLIC_ORIGIN` through the existing deployment's secret/config mechanism.
The GPU host receives signed input/output URLs, never R2 credentials. Grants
expire at their exact deadline and stop working once their job is terminal.
Uploads require Content-Length and SHA-256, safe GLB/PLY names, bounded valid
headers and atomic create-only storage. Retrying an existing file succeeds
only if its recorded checksum is identical. Cancellation revokes access;
a late response cannot turn a cancelled job into a success.

The read-only health diagnostic uses environment variables and sends no jobs:

```sh
python gpu/sam3d/diagnostics.py --host-health
```

An idle endpoint with zero warm workers is not proof of GPU readiness. Check
worker startup logs privately and run the explicit owner-approved smoke job.
Never paste signed URLs or API keys into diagnostics reports. The health command
accepts one RunPod endpoint ID, makes only a GET, refuses redirects, streams at
most 64 KiB and uses 5 s connect / 15 s idle-read timeouts. A 30 s cooperative deadline is
checked between chunks; this is not an independent hard wall-clock interrupt of
a slow socket. Responses close on every outcome. An unhealthy result exits 1;
a valid transport/schema check exits 0 and still does not prove model readiness.
`--load-models` requires `--gpu`; the flag cannot silently skip loading.

## 5. Hardware acceptance and pricing

The six conditions of #479 and the checker for them are in [QUALIFICATION.md](QUALIFICATION.md).

For a permitted image with several distinct objects, record:

- Image/mask hashes and dimensions, source/checkpoint pins, container digest,
  GPU SKU/driver/VRAM, full installation lock and seed.
- Cold startup, mask segmentation, each object's reconstruction, uploads,
  queue delay and end-to-end latency. Sample GPU utilization and memory using
  `nvidia-smi --query-gpu=timestamp,utilization.gpu,memory.used --format=csv -l 1`.
- Per-object GLB and optional PLY hashes; render material/colour and geometry
  in Chromium; inspect mask identity, occlusion and pose alignment.
- Scale calibration, rotated/off-centre bounds, floor placement, root hierarchy
  and independent edits. Confirm every applied reconstruction remains visual
  only, including after reload/export; single-view scale is not measurement.
- Malformed input and oversized/pixel-bomb images, failed transfers, timeout,
  cancellation before/during work, expiry during the final upload, host restart, lost response and duplicate
  delivery. Check partial uploads are not published/applied.

The optional recorder runs real inference on the already-authorized host and
writes timings, decoded RGB/mask hashes, runtime/GPU identity, output checksums
and sampled GPU utilization without copying
signed job URLs or exception text into its report:

```sh
python gpu/sam3d/benchmark.py --job /private/path/signed-job.json --output /private/path/sam3d-evidence
```

Keep the job input private. Label the evidence with the tested image digest
and GPU details; quality remains pending until an owner inspects the output.
This command was not run during the CPU-only engineering session. See
[performance experiments](PERFORMANCE.md) for caching, preprocessing, batching,
compression and concurrency decisions and their required hardware evidence.

There is no production SAM 3D credit row. The UI shows cost unavailable and
start is refused before a job is inserted until the owner approves measured
pricing. The offline calculator accepts explicit inputs, not default prices:

```sh
python gpu/sam3d/cost.py --rate-usd-second "$APPROVED_RATE" \
  --cold-seconds "$MEASURED_COLD" --object-seconds "$MEASURED_PER_OBJECT" \
  --objects "$OBJECT_COUNT" --storage-usd "$STORAGE_COST" --egress-usd "$EGRESS_COST"
```

Account for retries, billed minimums, active/idle worker policy and variable
cold starts. After the owner approves the evidence and budget, add the measured
price row and confirm the provider register. Keep #31 open until a real host
reconstruction has passed; mocks/static checks do not satisfy that dependency.


## Renewed CPU boundary validation

The renewed audit preserved #50/#53/#68's adapter, contract 2, coordinate mapping,
model environments and gates. New deterministic CPU regressions cover binary
SAM3 masks and mask/score counts, one-pixel image axes, deadline checks after each
upload, GLB chunk boundaries, complete model manifests/configured paths, conda
approval/drift, credential-safe transcripts, bounded health reads/exit status and
finite cost arithmetic. GLB checks validate the container envelope and JSON
metadata, not full geometry/material conformance. RunPod's execution policy must
still enforce a hard timeout during CUDA calls; the handler checks between
stages and after transfers. Interrupted jobs do not yield a success contract.

No gated checkpoint was downloaded and no real reconstruction, CUDA image build,
GPU utilization, quality, latency, approved full GPU lock or host price is inferred
from these CPU fixtures. Keep #31 open for the owner-controlled evidence above.
