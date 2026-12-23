# Optional ambience and effects (#393)

> **Historical notice (22 December 2026, #440).** "Owned nodes", "owned hardware" and
> "owned GPU" on this page mean machines that Scenographist operates, including rented
> ones.

These are the contracts for generating short nonmusical ambience loops and one-shots on owned nodes. **This is off by default, and nothing here generates sound.** The module is the request boundary, the quote and retry rules, and the checks a returned result must pass. All of it is pure TypeScript, tested against local stand-ins.

Manual sound placement (#387) never depends on this module. People can always author cues and supply their own recordings.

## Files

| File | What it does |
|---|---|
| `shared/sound-effects/request.ts` | Recipe schema covering a loop or one-shot, bounded duration, seed and channel layout. Also the availability gates and the rule that only owned nodes can be targeted. |
| `shared/sound-effects/quote-retry.ts` | Versioned quote, confirm or cancel, idempotency key, retries, completions, and settlement comparison. |
| `shared/sound-effects/acceptance.ts` | Result checks (model, build, seed, frames, rate, channels, clipping, loop seam, alignment, digest), stored replay, and a report of missing evidence. |

## Rules

- **A separate adapter.** It shares nothing with the third-party generation jobs in `worker/services/jobs.ts`. A request has no URL, host or provider field. Its only target is an owned node ID from S06's capacity list. No code here calls `fetch`.
- **Gates, all reported, in order:**
  1. the enabling flag (off by default; while it is off, no port is called);
  2. an approved model with a weights digest;
  3. an approved data provenance record;
  4. the model's recorded capabilities covering the recipe;
  5. owned capacity. `unknown` capacity counts as unavailable, never as zero.
- **Recipe.** It is either `ambience_loop` (2–60 s, no alignment tick) or `one_shot` (0.05–10 s, with an alignment tick). It also sets 44.1 or 48 kHz, mono or stereo, and an unsigned 32-bit seed. The seed is part of the recipe digest, so a retry keeps it.
- **Quote.** The quote is read through S12's boundary. If it is unavailable or invalid, the request is blocked with the reason. Owned GPU time is never assumed to be free.
- **Confirm or cancel.** Cancelling never calls the job port, so there is no job, reservation or charge.
- **Idempotency.** The key is the SHA-256 of actor, project and canonical recipe digest.
  - A retry after a lost response returns the same job.
  - The same key with a different recipe is refused (`IdempotencyConflict`).
  - Duplicate completions resolve to one asset reference. A different digest for the same job is a `conflicting_completion`.
  - An interrupted job never yields an asset.
- **Release.** Every accepted result is `pending_release`. Only S05 can release it.
- **Settlement.** `compareSettlement` is a pure, field-by-field comparison and writes no ledger.
- **Results.** Missing GPU seconds are reported as `unknown`. A result is rejected if its bytes do not hash to the reported digest. Stored results replay with no second job, and a stored result whose bytes changed is refused.

## Ports (owners)

These are local stand-ins. None of these protocols is forked here.

| Port | Owner | State on main (11 December) |
|---|---|---|
| Approved model and weights digest | S11 #394 | not present |
| Approved data provenance record | S11 #375 | not present |
| Owned capacity and job API | S06 #376 / #381 | not present |
| Executor on owned hardware | S07 #388 | not present |
| Versioned quote | S12 #361 | not present (`worker/services/pricing.ts` prices third-party providers only) |
| Settlement fixture | S06 #360 | not present; the tests use their own fixture |
| Release of a generated stem | S05 #363 / #374 | not present |

## What #393 acceptance still needs

`missingEvidence(kind)` returns this list for each effect type, keeping owned-node evidence separate from prerequisites.

**Owned-node evidence (none exists yet):** a run on an identified owned node, recording:
- the model, build and seed;
- duration, sample rate and clipping, measured on a real output;
- the loop boundary (for an ambience loop) or onset alignment (for a one-shot);
- GPU seconds from the node's own record;
- the output digest;
- replay and retry without duplicate material or charge, on the real job API.

**Prerequisites:** the approved model, provenance, capacity, quote and release path listed above, plus #387 (S1) merged.

Every check here runs on synthetic numeric arrays. **None of it is acceptance.**

## Release rehearsal (12 December)

`client/src/test/sound-effects/rehearsal.test.ts` chains the landed helpers end to end with local fakes: availability, quote, confirm, a lost job receipt, one job, validation, completion and selection. Fixture results, not acceptance.
- **Quotes:** `prepareEffect` now blocks, with nothing submitted, when the quote port throws, returns nothing, or returns a quote without a quote ID or catalogue version. Such a quote could not be settled.
- **Selection:** `selectableEffect` lets a generated effect into the project's choosable assets only after it has passed every check and S05 has released it with the same digest. Negative controls are never selectable: a clipped buffer, a digest mismatch, an unreleased file, or a release that names other bytes.
- **Gate:** real nonmusical generation stays behind the approved prerequisites listed by `missingEvidence`.
