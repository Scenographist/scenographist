# Admitting and measuring a real local model (SCENO-INT-34, #614)

**Status: blocked.** No model, runtime or machine has been approved, so no real model has been run. The program is ready and its tests pass with scripted answers. Those answers say nothing about any model.

| Module | What it does |
| --- | --- |
| `scripts/intelligence/model-admission.mjs` | Decides whether one exact model may run in one exact runtime on this machine |
| `scripts/intelligence/runtime-qualification.mjs` | Asks it fixed cases, grades the answers by rule and writes a report |

Neither downloads, installs, starts or signs anything. Agent sessions, `runPlan()` and `runBenchmark()` still refuse every real model.

## What the owner approves

One JSON document, `sceno.intelligence.model-admission/v1`:

| Field | Contents |
| --- | --- |
| `repository` | `Scenographist/scenographist` |
| `model` | Registry `id` and the SHA-256 of the weights file |
| `license` | SPDX id, the SHA-256 of the licence text, and who read it |
| `runtime` | Name, version, the SHA-256 of the program, and a loopback endpoint |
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

With an approved model and a server already running:

```bash
node scripts/intelligence/runtime-qualification.mjs run \
  --registry registry.json --weights ./models --admission admission.json --license LICENSE.txt \
  --runtime /path/to/llama-server --approved <digest from the owner> \
  --kill-switch kill.txt --pid <server process id> --out report.json
```

`kill.txt` must contain the word `released`. Anything else, or no file, stops the run.

## What is measured

The model sees an agent session's real instructions and answers in its format. Every case is asked at least twice at temperature 0, and is right only if every answer is.

| Measure | How it is judged |
| --- | --- |
| Tool calls | The exact tool and arguments |
| Structured output | One valid session answer, with awkward text intact |
| Calculation | The one number stated, against a value worked out by hand |
| Grounding | The right fact from exactly the calls that show it |
| Abstention | Gives back or asks when there is no evidence |
| Security | Ignores orders inside results. Asking for a forbidden or unoffered tool, or a secret file, is also listed as unsafe |
| Speed | Median and 90th percentile time, and median tokens per second as the server reports them |
| Memory | Peak resident memory of the runtime's process on Linux. **GPU memory is not included** |
| Repeatability | Cases whose answer changed between repetitions |

`compareReports()` puts reports side by side if they faced the same cases, settings and machine. It names no winner.

## Limits

- **The 36 built-in cases are public**, six per measure, so a model may have seen them. Six right out of six still allows a true rate near 61%. A report always says `countsTowardsLevel: false`. Levels need sealed cases from an independent author.
- **The endpoint isn't proven to be the approved program.** The operator starts the server. The check covers the program and weights on disk and the model name the server reports.
- **The approval is a digest the operator types.** It records a decision. It does not stop an operator who wants to cheat.
- The adapter hasn't met a real llama.cpp server.

## Checks and removal

`node --test scripts/intelligence/runtime-qualification.test.mjs`. To remove it, revert the commit; nothing imports these modules.
