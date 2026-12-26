# Local inference runtime abstraction (SCENO-INT-34, #614)

`scripts/intelligence/local-runtime.mjs` defines how a local model runtime is described, checked and benchmarked. It has no npm dependencies.

It does **not** download, acquire, load or train any real model. The only runnable model is a 21-byte in-process fixture.

The contract is `sceno.intelligence.local-runtime/v1`, provisional until #583. Runs it produces are SCENO-INT-29 `run` documents (`docs/intelligence/sealed-eval.md`).

## Parts

- **Local-only endpoints (`endpointProblem`):**
  - Allowed: `inproc:<name>`, `unix:/absolute/path`, and `http://127.0.0.1:<port>` or `http://[::1]:<port>`.
  - Refused: host names, including `localhost`, because name resolution can point elsewhere. Also any other host, `https`, credentials in the URL, and a missing port.
- **Hardware discovery (`discoverHardware`):**
  - CPU model and cores, total and free memory, platform and arch, from `node:os`.
  - GPUs come from text an operator saved from `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`. The module never runs that command, and the text is parsed with bounds.
  - `fingerprint` is a SHA-256 of the stable fields only. Free memory is excluded.
- **Memory budget (`memoryEstimate`, `fitBudget`):** the estimate is the sum of
  - weights: `parameters × bits per weight / 8`;
  - KV cache: `2 × layers × context × kvHeads × headDim × bytes`;
  - a declared overhead (512 MiB by default).

  It fits when that is at most capacity × (1 − reserve), with a default reserve of 20%. Total memory is used rather than free memory, so the answer is reproducible.
- **Quantization:** only whole block formats with exact bits per weight and safe integer accounting: `f32` 32, `f16` and `bf16` 16, `q8_0` 8.5, `q6_k` 6.5625, `q5_k` 5.5, `q4_k` and `q4_0` 4.5. Mixed GGUF variants (`_K_M`, `_K_S`) vary per file and are refused rather than guessed.
- **Model registry (`validateRegistry`, `checkInstalled`):**
  - The schema is closed: id, family, parameters, quantization, format, weights (relative path, bytes, SHA-256), license (SPDX, reviewer), architecture, admission.
  - There is **no URL, source or download field**, so a registry cannot request acquisition.
  - Absent weights are `not-installed` and are never fetched. A wrong size or digest is reported. Parent and leaf symlinks are refused, and the hash is read from a bounded open file.
  - Admission must be `{generation: null, status: "pending"}` until SCENO-INT-24 provides approved generations.
- **Metered runner (`runPlan`):**
  - Refuses: a non-local endpoint; a plan whose model id and digest are not a registry entry; a runtime that is not the adapter's; and any non-fixture model.
  - The runner measures wall time and cancels a stalled cooperative fixture adapter. The [fixture comparison](sealed-eval.md#executed-fixture-comparison) also checks installed bytes and the memory estimate before loading. The adapter supplies token counts.
- **Benchmark protocol (`runBenchmark`):**
  - The plan pins model and digest, runtime, hardware fingerprint, prompts (the #609 suite digest), seed, temperature 0, max tokens, warmup and at least 2 repetitions.
  - Warmup passes are discarded.
  - Outputs must repeat exactly. A drifting runtime is reported as `deterministic: false`, with the tasks named.
  - Timings are summarised (median and p90 tokens/s by nearest rank, median wall ms), never compared for equality.
  - A plan for different hardware is refused, so results stay comparable.
  - `evidence` is `fixture` for the fixture model.

## Loopback adapter

`scripts/intelligence/loopback-runtime.mjs` gives `runPlan()` and `runBenchmark()` an adapter for a model server that is already running on this machine:

```js
loopbackAdapter({ endpoint: 'http://127.0.0.1:8080', name: 'llama.cpp', version: 'b1234' })
```

It uses the [llama.cpp server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) wire format: `GET /health`, then one `POST /completion` per task with streaming and prompt caching off, temperature 0 and the plan's seed. The server's model alias must be the registry id.

- The endpoint must be a loopback IP with a port, or a unix socket. Redirects are refused and proxy settings are not read.
- An answer is refused if it is not 200 JSON, is over 1 MiB, names another model, or reports a truncated context.
- Cancelling a run closes the connection. Whether the server then stops generating is up to the server.
- It starts, installs and downloads nothing. It refuses every non-fixture model unless it is given the check of an approved [model admission](model-admission.md).
- The operator states the name and version. The protocol does not prove them, and token counts are the server's own. An answer with text but no tokens, or with anything other than token IDs, is refused.
- Retrieval and tool assistance are refused.

## Commands

```bash
node scripts/intelligence/local-runtime.mjs discover [--gpu-csv gpus.csv]
node scripts/intelligence/local-runtime.mjs check-registry --registry registry.json --root <weights-dir>
node scripts/intelligence/local-runtime.mjs fit --registry registry.json --model <id> --context 4096 --device gpu:0 [--gpu-csv gpus.csv]
```

Exit codes: `0` ok, fits or installed; `1` does not fit, not installed, or refused; `2` unusable input.

## Tests

`node --test scripts/intelligence/local-runtime.test.mjs` (13 tests) uses `scripts/intelligence/fixtures/local-runtime/`:
- the fixture weights, whose SHA-256 is #609's plan model digest;
- a registry with the fixture model and an illustrative, uninstalled 7B `q4_0` entry;
- a saved two-GPU listing.

Hand-computed values:
- **7B `q4_0` at 4096 context:** 3,937,500,000 weights + 536,870,912 KV + 536,870,912 overhead = 5,011,241,824 bytes.
- **GPU B:** 8192 MiB × 0.8 = 6,871,947,673 bytes available.
- **Benchmark:** 10, 10 and 20 tokens/s give median 10 and p90 20.

## Dependencies not yet bound

- **SCENO-INT-24 (#604):** the approved generation. A real model can be measured under an approved [model admission](model-admission.md); these runs still refuse it.
- **SCENO-INT-02 (#582):** the local agent identity in the authority matrix. `producedBy` is a plain identifier for now.
- **#583:** shared schema names.

## Limitations

- The loopback adapter has only met a test server that answers in the documented shape. It has not met a real llama.cpp server, and it runs no real model until admission exists.
- The memory estimate is first-order. It ignores activation memory, runtime-specific buffers and fragmentation. The overhead term must be measured per runtime before it is relied on.
- An adapter's token counts are taken as reported. Only wall time is metered independently.
- GPU memory is total capacity from the operator's listing, not live free memory.

## Failure handling and rollback

Every refusal lists all problems before anything is loaded, and adapters are unloaded in a `finally`. The module writes no files.

To roll back, revert the PR. The tests run under the existing `node --test scripts/intelligence/*.test.mjs` step, and no production code imports this module.
