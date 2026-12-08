# Approved GPU locks

There is no verified CUDA installation lock yet. Do not invent one.

A candidate `LOCK_MODE=record` build records complete pip freezes, dependency
constraints and conda explicit URLs in `/app/build-records`. After a successful
Linux/CUDA build and hardware acceptance, copy `sam3d.constraints`,
`sam3.constraints`, `sam3d.freeze`, `sam3.freeze`, and both
`sam3d.conda-explicit.txt` / `sam3.conda-explicit.txt` here and rebuild with
`--build-arg LOCK_MODE=verify`. That mode replays the approved conda artifact URLs/checksums, constrains pip
resolution and fails if either conda inventory or pip freeze differs. All six
files must exist before fetching/installing dependencies. Explicit conda files
require the @EXPLICIT marker and SHA-256 checksums; the recorder canonicalizes
the pinned micromamba output. Credential-bearing URLs are never lock artifacts. Pin the tested
resulting container digest for deployment. Verify model manifests separately.

The CPU test environment is already hash-locked in `requirements-cpu.lock`.
CUDA extension compilation, the full GPU lock and container build remain
hardware/Linux-builder checks; this directory is deliberately not fabricated.
