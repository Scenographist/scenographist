# SAM 3D engineering work ledger (#31)

Current task: harden the proposed implementation in PR #50 in an isolated
checkout/branch `codex/sam3d-deployment-hardening`, based on PR #50 head
`4d60d9f38d4aa2ebb797f04a33ca2b3d63c4aa05`. No other session's checkout changed.
PR #50 merged during work. The follow-up was rebased onto main
`8c9b297d0200dce3246e940449b8368e4d22aebf`, preserving #48's model upload
path while adding the host submission guard. It targets main.

## Audit completed

- Read issue #31 and its comment, PR #50 description/comments/CI and every
  original file in `gpu/sam3d` before writing code.
- PR #50 merged; its initial CI passed. Main and the PR branch are refreshed
  during the work. No gated terms accepted or paid infrastructure provisioned.
- Audited pinned public SAM 3 / SAM 3D source, inference signatures, transforms,
  dependency conflicts, setup order, checkpoint metadata and licence text.
- Found shared-environment timm/ftfy conflicts, missing checkpoint subdirectory,
  wrong camera/GLB pose conversion, non-atomic uploads, grants usable after
  cancellation, speculative pricing and cancellation/submission races.

## Implementation completed

- Separate segmentation process/environment; source/checkpoint/container pins;
  CPU hash lock; actual-install lock recording/verification; read-only models.
- Explicit host contract v2 for the corrected protocol; stored layout schema
  and D1 tables remain compatible.
- Scale/rotation/GLB-local/PLY frame conversion; malformed file/mask/image
  handling; deadlines; request timeouts; sanitized failures.
- Active-job grants, streamed headers/SHA-256, atomic no-overwrite writes,
  expiry boundary, cancellation races and interrupted-submission watchdog.
- No production SAM 3D price until owner-supplied measurements are approved.
- Deployment diagnostics, offline cost estimates and owner deployment runbook.

## Validation so far

- 18 deterministic CPU tests passed locally (Python 3.9.6; model-free).
- After rebasing on the merged #45/#48/#50/#46 integration, 461 Worker
  tests and 87 client tests passed. Typechecks and client build passed.
- AST source audit passed at the pins in gpu/sam3d/pins.json.
- 19 focused SAM 3D Worker tests passed, including transfer integrity,
  cancellation/submission races, revoked grants and geometry calibration.
- CPU/hash-lock and static Dockerfile BuildKit validation are added to CI.
- GPU dependency resolution/compilation is not represented by the static check.
- Five offline Chromium E2Es passed on isolated port 4191. Two optional external
  GLB fixture tests were skipped (fixtures not supplied to this check).
- The existing process on port 4180 was left untouched.
- Docker and NVIDIA GPU are unavailable on this host. No actual container
  build, checkpoint load, GPU utilization, latency or output-quality result.

## External checks retained

Owner acceptance/access for both gated checkpoints; Linux/CUDA build with a
complete approved GPU lock; authorized GPU reconstruction and benchmark;
owner-approved rate/price, RunPod endpoint and secrets; provider enablement.
No fixture is represented as recorded GPU output. See gpu/sam3d/SOURCES.md.

PR and CI results will be recorded after publication.
