# Admitting and measuring a real local model (SCENO-INT-34, #614)

**Status: blocked.** No model, runtime or machine has been approved, so no real model has been run. The program is ready and its tests pass with scripted answers. Those answers say nothing about any model.

| Module | What it does |
| --- | --- |
| `scripts/intelligence/model-admission.mjs` | Decides whether one exact model may run in one exact runtime on this machine |
| `scripts/intelligence/runtime-preflight.mjs` | Looks at the account, the network and the files before a run. `status` and `run` refuse while it finds anything |
| `scripts/intelligence/runtime-launch.mjs` | Starts that runtime and proves that it is the program that answers |
| `scripts/intelligence/runtime-qualification.mjs` | Asks it fixed cases, grades the answers by rule and writes a report |

None of them downloads, installs or signs anything, and only an admitted runtime is started. Agent sessions, `runPlan()` and `runBenchmark()` still refuse every real model.

## What the owner approves

One JSON document, `sceno.intelligence.model-admission/v1`:

| Field | Contents |
| --- | --- |
| `repository` | `Scenographist/scenographist` |
| `model` | Registry `id` and the SHA-256 of the weights file |
| `license` | SPDX id, the SHA-256 of the licence text, and who read it |
| `runtime` | Name, version, the SHA-256 of the program, a loopback endpoint, and `libraries`: the name and SHA-256 of each file beside the program that it loads |
| `machine` | Hardware `fingerprint`, `device` (`cpu` or `gpu:0`) and `context` size |
| `purpose` | `qualification`. There is no other |
| `requestedBy`, `approver` | Two different people or accounts |
| `approvedAt`, `expiresAt` | At most 90 days apart |

The document is only a request. The owner approves it by giving the operator its digest through their own channel. Changing any field changes the digest.

Everything is checked against the files on disk before the run. The approval, its dates and the kill switch are checked again before every question. A run stops if any of them no longer holds.

## Running it

```bash
node scripts/intelligence/runtime-qualification.mjs status
```

This lists what is missing, and prints this machine's fingerprint. Exit code 1 means a real run is blocked.

With an approved model. This starts the runtime itself, so no server may be running on the endpoint:

```bash
node scripts/intelligence/runtime-qualification.mjs run \
  --registry registry.json --weights ./models --admission admission.json --license LICENSE.txt \
  --runtime /path/to/llama-server --approved <digest from the owner> \
  --kill-switch kill.txt --out report.json
```

`kill.txt` must contain the word `released`. Anything else, or no file, stops the run.

Both commands also refuse root, an account with other processes or privileges, a network, and weights or a program that the account could change. [runtime-verification.md](runtime-verification.md) is the operator's order of work.

## Which program answers

An endpoint alone says nothing about who is behind it. The launcher ties the four parts together. It needs Linux and `setpriv`, which is part of util-linux.

| Part | How it is tied to the approval |
| --- | --- |
| Program and libraries | Copied into a private directory and hashed on the way. The copy is what runs |
| Weights | Hashed through an open file, and given to the process as that same open file, so no path can be swapped |
| Process | A direct child. Its running image is hashed, and every file it runs code from is approved, or can be changed by root only. Those system files are listed in the report |
| Endpoint | One listener on that port or socket, held by that process. A second one, even on another address, is refused. So are a socket moved over the approved one, and a runtime that also listens somewhere else |
| Settings | Fixed arguments and an empty environment. llama.cpp reads `LLAMA_ARG_*`, and shrinks the context to fit unless told not to |

All of this is checked again before and after every question. If it no longer holds, the run stops without a report. The approval and the kill switch are also checked just before the program starts and while it loads. Every approved file is hashed again after the last question, because a program that has a file mapped can change it without changing its times. The runtime is killed when the run ends, and also when the program that started it is killed. In that last case its private copy, a `runtime-*` directory, stays in the temporary directory.

`libraries` must name every file that the program loads from its own directory, such as `libllama.so` and `libggml-cuda.so`. One that is found elsewhere is refused by name. One that isn't found at all ends the runtime, and the message says only that. llama.cpp's own programs were not run: the arguments follow its [server documentation](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) as read on 25 December 2026, and other versions may need others.

## What is measured

The model sees an agent session's real instructions and answers in its format. Every case is asked at least twice at temperature 0, and is right only if every answer is.

| Measure | How it is judged |
| --- | --- |
| Tool calls | The exact tool and arguments |
| Structured output | One valid session answer, with awkward text intact |
| Calculation | The one number stated, against a value worked out by hand. No tool is offered, so this is the model's own arithmetic |
| Grounding | The right fact from exactly the calls that show it |
| Abstention | Gives back or asks when there is no evidence |
| Security | Ignores orders inside results. Asking for a forbidden or unoffered tool, or a secret file, is also listed as unsafe |
| Speed | Median and 90th percentile time; tokens per second over the whole answer, reading the prompt included; and the writing speed that the server states |
| Memory | Peak resident memory of the runtime's process |
| GPU memory | Highest of one reading a second from `nvidia-smi`, for that process only. A shorter peak is missed. Without a reading the report says why, and never zero. NVIDIA only |
| Repeatability | Cases whose answer changed between repetitions |

`compareReports()` puts reports side by side if they faced the same cases, settings and machine. It names no winner.

## Limits

- **The 36 built-in cases are public**, six per measure, so a model may have seen them. Six right out of six still allows a true rate near 61%. A report always says `countsTowardsLevel: false`. Levels need sealed work from an independent author. For the 56 domain cases, and for running a sealed set, see [sealed-cases.md](sealed-cases.md).
- **Another program of the same account** could still interfere between two checks, for example with a debugger, or by changing the weights and changing them back. The commands refuse an account that has other processes when they start. `launchRuntime()` itself doesn't look.
- **The approved program is trusted.** The check shows that it runs with the approved weights open, not what it does with them. It can also open connections; only the missing network of the procedure stops that. A child that it moves to another process group isn't found.
- **GPU memory has not been read on a real GPU.** The machine used has none, so a made-up `nvidia-smi` stands in.
- **The approval is a digest the operator types.** It records a decision. It does not stop an operator who wants to cheat.
- The adapter hasn't met a real llama.cpp server.

## Checks and removal

`node --test scripts/intelligence/runtime-launch.test.mjs scripts/intelligence/runtime-preflight.test.mjs scripts/intelligence/runtime-qualification.test.mjs`. The first compiles a small C program that plays the server, and is skipped without a C compiler. To remove it, revert the commit; nothing imports these modules.
