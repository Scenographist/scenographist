# Approved GPU locks

There is no verified CUDA installation lock yet. Do not invent one.

A candidate `LOCK_MODE=record` build records complete pip freezes, dependency
constraints and conda explicit URLs in `/app/build-records`. After a successful
Linux/CUDA build and hardware acceptance, copy `sam3d.constraints`,
`sam3.constraints`, `sam3d.freeze`, `sam3.freeze` here and rebuild with
`--build-arg LOCK_MODE=verify`. That mode constrains transitive resolution and
fails if installed packages drift from the approved freeze. Pin the tested
resulting container digest for deployment. Verify model manifests separately.

The CPU test environment is already hash-locked in `requirements-cpu.lock`.
CUDA extension compilation, the full GPU lock and container build remain
hardware/Linux-builder checks; this directory is deliberately not fabricated.
