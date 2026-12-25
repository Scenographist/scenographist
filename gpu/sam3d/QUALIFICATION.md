# SAM3D on a real GPU: qualification package

For [#479](https://github.com/Scenographist/scenographist/issues/479). **Nothing here has run on a GPU. No model weight was downloaded, no licence was accepted and nothing was rented.** This page and `qualify.py` say what must be true first, what to do, and how the result is judged.

## Before anything is downloaded or rented

| Needed | Who | Where it is recorded |
| --- | --- | --- |
| Licence of both checkpoints read and accepted. Both are gated and under the SAM License, not Apache or MIT. | Owner | Privately, with the date |
| Purpose of each model: never, comparison only, starting point, or production (D6) | Owner | [#439](https://github.com/Scenographist/scenographist/issues/439), with a rights record in #454 |
| Provider, machine and limit (D2a), then this one rental (D2b) | Owner | #439 |
| NVIDIA driver terms (D24) | Owner | #439 and #441 |
| RunPod Serverless is out unless D3 says otherwise. The runbook's section 4 describes that service. | Owner | #439 |
| Six dependency lock files. `gpu/sam3d/locks/` holds none yet: they come from a first real build. | Engineer, after the rental | A reviewed pull request |

If the purpose is recorded as "never", stop here: #479 then closes without a run.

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
