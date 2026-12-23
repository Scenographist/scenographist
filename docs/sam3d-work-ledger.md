# SAM 3D engineering work ledger (#31)

## Renewed audit on main07e1924 (8 December2026)

The existing #50/#53/#68 implementation is preserved. All24 tracked
`gpu/sam3d` files, issue comments and related PRs were read before editing.
The pinned source-interface audit and19-test baseline passed again. Public
metadata for both exact checkpoint revisions still reports manual gates and
custom licences; no weights or permissions were acquired.

New CPU regressions reproduced mask channel/shape and binary-validation gaps,
late success after the final upload deadline, GLB chunk overrun acceptance,
unmanifested/configured-outside weights passing preflight, conda approval/drift
being ignored, credential-bearing conda transcripts, infinite cost totals and
unbounded/mis-scoped health checks returning a successful CLI status.

The follow-up fixes these boundaries without changing contract2, shared scene
schemas, coordinates, signed grants, price rows or provider clearance. Current
local checks:37 deterministic CPU tests (Python3.9.6 existing environment),
22 SAM Worker tests, all three TypeScript targets, shell syntax, diff checks
and exact upstream AST pins passed. [PR93](https://github.com/Scenographist/scenographist/pull/93)
merged as 6d73941 after all seven PR CI jobs passed. Post-merge
[main run48018592972](https://github.com/Scenographist/scenographist/actions/runs/48018592972)
also passed all seven: 37 CPU tests on Python3.11/hash lock, 638 Worker / 160 client /
3 security tests, all TypeScript targets/build/audit zero, static BuildKit and
independent export/CAD/MVR checks, plus 33 Chromium cases/three intentional skips
(6.7 min). The skips are two optional external assets and the opt-in hardware
observation. Static BuildKit is not a full CUDA build or reconstruction.

GPU verify mode now requires six owner-approved files and replays/compares
hashed conda artifacts as well as the pip freeze. No approved GPU lock was
fabricated. Model manifests cover all non-cache snapshot files, reject links,
and bind configured paths to the verified inventory. Health output has byte
and idle-read limits plus a cooperative between-chunk deadline; it is not a
hard interrupt of an arbitrarily slow socket or proof of model readiness.

External gates remain owner checkpoint access, Linux/CUDA build and complete
approved GPU lock, actual inference/quality/VRAM/latency/utilization evidence,
host deployment/credentials, measured pricing and provider enablement. No
compatible NVIDIA runtime or Docker daemon exists locally. No paid job,
provisioning, gated acceptance, secrets exposure or false GPU result occurred.
The [issue31 evidence](https://github.com/Scenographist/scenographist/issues/31#issuecomment-7510593389)
records the external checks still outstanding. The earlier record below is history.

## Previous implementation record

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
- After rebasing on the merged #45/#48/#50/#46 integration, 464 Worker
  tests and 87 client tests passed. Typechecks and client build passed.
- AST source audit passed at the pins in gpu/sam3d/pins.json.
- 22 focused SAM 3D Worker tests passed, including transfer integrity,
  cancellation/submission races, revoked grants and geometry calibration.
- The final full-suite run passed after an existing 60-mesh review test hit a
  five-second timeout once; that test also passed in an isolated rerun. No
  unrelated test timeout or implementation was changed.
- CPU GLB round-tripping retains vertex colours; the PLY exporter receives
  aligned coordinates, uniform scale, rotation and kernel size.
- CPU/hash-lock and static Dockerfile BuildKit validation are added to CI.
- GPU dependency resolution/compilation is not represented by the static check.
- Five offline Chromium E2Es passed on isolated port 4191. Two optional external
  GLB fixture tests were skipped (fixtures not supplied to this check).
- The existing process on port 4180 was left untouched.
- Docker and NVIDIA GPU are unavailable on this host. No actual container
  build, checkpoint load, GPU utilization, latency or output-quality result.

## External checks retained

> **Historical notice (22 December 2026, #440).** The RunPod endpoint, its secrets and
> provider enablement are superseded. Decision D1 in the register of #439 rules out hosted
> model, CAD and generation services. #31 continues on the Scenographist-operated node
> agent (#388), and third-party weights wait for decision D6.

Owner acceptance/access for both gated checkpoints; Linux/CUDA build with a
complete approved GPU lock; authorized GPU reconstruction and benchmark;
owner-approved rate/price, RunPod endpoint and secrets; provider enablement.
No fixture is represented as recorded GPU output. See gpu/sam3d/SOURCES.md.

PR: https://github.com/Scenographist/scenographist/pull/53 (targets main).
CI: https://github.com/Scenographist/scenographist/actions/runs/47949799041
passed all four jobs (validate, CPU/hash-lock, static BuildKit and Studio E2Es) at
`6243fd753407c8debb7cbdf93b3605b7d97c2e68`. The final regression/ledger update
is revalidated by the PR's current checks; use that live check status when
resuming. Static container validation is not a full CUDA build.

Remaining external blocker: owner-controlled checkpoint access and authorized
Linux/CUDA build/hardware deployment. No other backlog issue is being taken over
in this side conversation. No source/model permission or runtime price is assumed.
