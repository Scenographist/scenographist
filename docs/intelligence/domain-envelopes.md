# Domain payloads as shared records (#592, #593, #594, #619, #620)

`scripts/intelligence/domain-envelopes.mjs` writes five payloads as
`sceno.intelligence.domain-receipt` records ([schemas.md](schemas.md), #583).

| Payload | Record check | Written in CI |
|---|---|---|
| `scenographist.audio-timing/1` | `audio.timing-gain` | yes, after a replay |
| `scenographist.audio-interop-oracle/1` | `audio.interop-oracle` | yes, after a replay |
| `scenographist.render-sim-oracle/1` | `render.oracle`, `simulation.oracle` | yes, after a replay |
| `scenographist.mvr-receiver/2` | `mvr.parser-readback` | yes, after the check against the files |
| `scenographist.gpu-visual/2` | `gpu.still-comparison` | no: there is no observed run |

The render and simulation payload becomes two v2 records, one per domain; the
others are v1. Its cases run on the CPU reference, and the records say so: they
are not evidence of a GPU, a shader or a physics engine.

```bash
node --import tsx scripts/intelligence/domain/audio/receipt.ts --out test-results/audio.json
node --import tsx scripts/intelligence/domain/audio/receipt.ts --verify test-results/audio.json --sha "$(git rev-parse HEAD)"
node scripts/intelligence/domain-envelopes.mjs test-results/audio.json --out test-results/domain-receipts --tested-sha "$(git rev-parse HEAD)"
npm run test:intelligence
```

## What a record keeps, and what it cannot

The payload is an input of the record, by digest. It stays the full account:
the inputs of each case, text answers, findings and the list of what was not
run. **Read that list with the record:** `passed` covers the software checks
only.

- Numbers keep their value and tolerance. Samples, seconds, radians, hertz and
  metres keep their unit. Ticks and frames become `count`; the unit table has neither.
- A text answer becomes a count: 1 expected, 1 if it matched.
- A product function that throws or returns no number gives a failed count,
  never an unmeasured value.
- 8-bit colour levels become a share of full scale (2 levels is 2/255).
- Names have at most four segments; later ones are joined with `-`, and a
  leading minus is written `neg`. Two ids that would share a name are refused.
- More than 256 cases become several records, `.part-<n>-of-<total>`.
- GPU frame time and peak memory are always `unmeasured`, so a GPU record is
  `incomplete` until a run measures them.
- `receiver` is `null` everywhere: parser libraries and reference code are not
  receiving applications. The GPU comparator is the project's own code, so its
  oracle is marked not independent.

## Refusals (exit 2, nothing written)

| Code | When |
|---|---|
| `INVALID_PAYLOAD` | The payload's own closed check finds a problem |
| `UNKNOWN_PAYLOAD`, `MALFORMED_PAYLOAD` | No domain takes it, or it is not JSON |
| `REVISION_MISMATCH`, `DIRTY_PAYLOAD` | Built from another commit or from changed files |
| `DIGEST_MISMATCH`, `MISSING_INPUT` | A named file or MVR archive differs or is absent |
| `NOT_A_MEASUREMENT` | A GPU fixture, which is a rehearsal |
| `DEVICE_NOT_ATTESTED` | A GPU device that reports itself physical, virtual or unknown |
| `VERDICT_CHANGED`, `NAME_COLLISION`, `UNKNOWN_UNIT` | The record would not say what the payload says |

A payload that agrees with itself can still be invented. Replay it first, as CI
does. Nothing here signs a record.

## Rollback

Revert the commit. Product code, migrations and stored data are not involved.
The two CI steps go with it, and the payloads list `envelope-binding` as not
run again.
