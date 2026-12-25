# SAM3D on a real GPU: qualification package

For [#479](https://github.com/Scenographist/scenographist/issues/479). **Nothing here has run on a GPU. No model weight was downloaded, no licence was accepted and nothing was rented.** This page and `qualify.py` say what must be true first, what to do, and how the result is judged.

## Before anything is downloaded or rented

| Needed | Who | Where it is recorded |
| --- | --- | --- |
| Licence of both checkpoints read and accepted. Both are gated and under the SAM License, not Apache or MIT. | Owner | Privately, with the date |
| Purpose of each model: never, comparison only, starting point, or production (D6) | Owner | [#439](https://github.com/Scenographist/scenographist/issues/439), with a rights record in #454 |
| Provider, machine and limit (D2a), then this one rental (D2b) | Owner | #439 |
| NVIDIA driver terms (D24) | Owner | #439 and #441 |
| A way to run it without RunPod Serverless, which is out unless D3 says otherwise. The runbook's section 4 describes that service. The handler would become a recipe of our own agent. | Engineer, after D3 | #439 |
| Six dependency lock files. `gpu/sam3d/locks/` holds none yet: they come from a first real build. | Engineer, after the rental | A reviewed pull request |

If the purpose is recorded as "never", stop here: #479 then closes without a run.

## What is fixed, and where

| Subject | State |
| --- | --- |
| Exact models | `pins.json`: one source commit and one checkpoint revision for each. `sam3d` is `facebook/sam-3d-objects`, `sam3` is `facebook/sam3`. |
| File hashes | **Not known yet.** Whoever accepts the licence makes the manifest with `model-manifest.py` after the download. The program refuses to start when a file differs from it. |
| Availability | Both checkpoints need manual approval by the publisher. Last read without signing in on 8 December 2026, see [SOURCES.md](SOURCES.md). |
| Dependencies | Exact for the CPU tests. For the GPU: pinned base images and main packages, **no complete lock yet**. A qualifying image must be built with `LOCK_MODE=verify`. |
| Input | Contract 2. One PNG, JPEG or WebP of at most 20 MiB and 16 million pixels, 1 to 12 objects, a whole-number seed, GLB and optionally PLY. Links only to our own origin, with an expiry. |
| Output | For each object: a GLB of at most 100 MiB, a label, a score, a position, a rotation and a size, in OpenCV axes. A guess from one picture, never a measurement. |
| Resources | At least 32 GiB of GPU memory, from the publisher's advice and not measured here. One job at a time, 20 minutes at most. |
| Benchmark | `benchmark.py` on the approved machine: the same input and seed, one cold and at least five warm runs, with 1, 4 and 12 objects. Record every time, peak memory and output digest. Do not drop slow runs. [Details](PERFORMANCE.md). |

**When something fails.** Bad input, an expired link, no object found, a wrong mask or a wrong file each end the job with an error that holds no link and no key. A file is uploaded only after its own check, and files uploaded before a failure are not published: only a completed job is. Nothing falls back to a CPU or a hosted service.

**Independent check of the output.** The node does not grade itself. On another machine, for each GLB, with the digest the control plane stored:

```bash
python gpu/sam3d/verify_output.py chair-1.glb --sha256 <stored digest>
```

It uses none of the handler's code. It refuses another file, a link to anything outside the file, a corner that is not a finite number, a triangle with a missing corner and a mesh that the scene does not show. The size it prints is the one a viewer shows, after every move, turn and scale. Whether the shape matches the picture is for a person to judge (#31).

## Security review

Read from the code on 25 December 2026. Nothing was run on a GPU.

| Risk | Today | Before a run |
| --- | --- | --- |
| A checkpoint can run code. PyTorch files may hold pickled programs, and the SAM 3D pipeline file names the classes to load. | Exact revisions, and a manifest of hashes checked at start | Treat both as untrusted programs: no network, no credentials, read-only files, limits enforced by the kernel (#448) |
| The build downloads and compiles code | Base images by digest, sources by commit | Complete locks, then a rebuild with `LOCK_MODE=verify` that gives the same package list |
| The handler needs the network to fetch and upload | Only our origin, no redirects, no private links in errors | As a recipe of our agent it gets files, not links, and no network |
| Model download at run time | Offline switches are set and files are mounted read-only | Confirm with the network off |
| Data left behind for the next job | Temporary folders are deleted after each step | Condition "cleanup" below, and one customer for each machine (D15) |
| CUDA extensions are native code that parses model data | Not reviewed | Accept for one made-up input only, on a rented machine that is destroyed afterwards |

## The six conditions

Use one made-up image, never a customer's. Fix the pass limits in the record **before** the run.

| Condition | Do | Passes when |
| --- | --- | --- |
| Resource limits | Run a job near the limits, then one over the time limit | The second is stopped, the next job works, and peak memory is below what the GPU has |
| Cancellation | Cancel one job while it waits and one during reconstruction | The first never runs, the second stops in time, and neither publishes |
| Missing device | Start the same image without a GPU | It accepts no work and says why |
| Driver compatibility | Load both models and run each once | Both run on the GPU, on the approved driver, without falling back to the CPU |
| Cleanup | Look for files, processes and GPU memory after success, failure and cancellation, then remove the machine | Nothing is left, in the container or at the provider |
| Exactly one settlement | Deliver a finished job twice and lose one completion reply | One settlement and one published output |

The timeout during a CUDA call depends on the host: the handler checks its deadline only between stages.

## Record and check

```bash
python gpu/sam3d/qualify.py --template > private-record.json
```

Fill it in during the run and keep it out of the repository. Then:

```bash
python gpu/sam3d/qualify.py --record private-record.json
```

It ends with `ready-for-owner-review`, or lists every problem and exits with 1. It never approves. It refuses a CPU or software device, a GPU or driver other than the approved one, a checkpoint other than the pinned one, a missing answer, and a record that holds a link or a credential. It reads what people wrote down and cannot tell whether that is true, so the logs named by digest must be kept for the owner.

Speed, cost and the quality of the reconstruction are separate: see sections 5 and following of [the runbook](README.md) and #31.
