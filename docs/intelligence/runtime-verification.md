# Verifying a real runtime and model

SCENO-INT-34 (#614), with #604. **This procedure has not been carried out.** No model, runtime or machine is approved. Until its record exists, everything about the launcher rests on a small C program that plays the server and a made-up `nvidia-smi`.

[model-admission.md](model-admission.md) explains the modules. This page is the order of work for the operator.

## Before anything starts: the owner decides

| Decision | Why it is needed |
| --- | --- |
| The model, its licence and its exact weights file | Fetching weights is an acquisition |
| The runtime release and its libraries | The same |
| The machine, and a separate account on it | Making an account changes the system |
| Who approves, who operates and who reviews | They must be different people |

Nothing in this repository downloads, installs or creates any of these.

## 1. The account and its surroundings

The runtime gets an account that does nothing else. Another account owns the program and the weights, so the runtime's account can read but not change them. The run has no network.

These commands need root and the owner's approval. `sceno-runtime`, the paths and the endpoint are examples. The endpoint is a Unix socket in a private directory, because it needs no network at all: in the new network even the loopback is off.

The launcher's own tests, with the C program, passed under such an account with only the loopback on.

```bash
unshare --net setpriv --reuid sceno-runtime --regid sceno-runtime --clear-groups --inh-caps=-all --bounding-set=-all env -i PATH=/usr/bin:/bin bash --noprofile --norc
```

In that shell:

```bash
node scripts/intelligence/runtime-preflight.mjs --weights /srv/models --runtime /srv/runtime/llama-server
```

It changes nothing. It must exit 0; `status` and `run` ask the same and refuse otherwise. It names root or its group, any capability, other processes of the account, any network interface but the loopback, settings such as `LD_PRELOAD`, and files that the account could change. A fact that can't be read is a problem.

## 2. What is missing

```bash
node scripts/intelligence/runtime-qualification.mjs status --registry registry.json --weights /srv/models --admission admission.json --license LICENSE.txt --runtime /srv/runtime/llama-server --approved <digest from the owner> --kill-switch kill.txt
```

Exit code 1 means that something still blocks the run.

## 3. The refusals, with the real program

Do these **before** the measured run. Each must be refused. One that isn't ends the work: report it and don't measure.

| Try | Expected |
| --- | --- |
| Run as root, or with a network | `status` names it |
| Change one byte in a copy of the weights | `weights: not the approved ones`, or a blocker about the weights |
| Leave one library out of `libraries` | The library is named, or the runtime ends |
| Use the program of another release | The program isn't the approved one |
| Listen on the endpoint first with another program | `endpoint: something is already there` |
| Set `LLAMA_ARG_CTX_SIZE=1` in the shell | No effect: the report shows the approved context |
| Write another word in `kill.txt` during the run | The run stops without a report |
| Kill the runtime during the run | `the approved process has ended`, and no report |
| Kill the program that started it with `SIGKILL` | The runtime ends too, and nothing listens on the endpoint |
| Start again after that | It runs normally from the beginning. Nothing is resumed |
| Let the admission expire, or give another digest | Nothing starts |

## 4. The run

The same command with `run`, `--out <a new file in a directory the account can write>` and no other change. On a GPU, compare the report's memory with `nvidia-smi` in a second terminal: that reading has never been tested on a real GPU.

## 5. The record

Keep the report, the admission, the preflight output and one line per refusal: what was tried, the exact message, the time and who did it. A person who did not operate the run checks that the hashes in the report are those of the admission.

This shows that **one** model ran in **one** runtime on **one** machine and how it did on 36 public cases. It counts towards no level: `countsTowardsLevel` is always `false`. Levels need sealed real tasks.

## Afterwards

Write any word but `released` in `kill.txt`. To withdraw the approval, stop giving out its digest and let it expire: the document itself can't be revoked. The launcher removes its private copy when it ends normally. After a `SIGKILL`, a directory `runtime-*` is left in the temporary directory and has to be removed by hand.

## Checks and removal

```bash
node --test scripts/intelligence/runtime-preflight.test.mjs scripts/intelligence/runtime-launch.test.mjs
```

To remove the preflight, revert the commit. Nothing imports it.
