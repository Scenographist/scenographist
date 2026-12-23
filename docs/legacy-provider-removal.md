# Removing the retired provider code: delete and keep map (#453)

Status: proposal. Nothing here is deleted. #453 waits for decision D16 (delete or
quarantine, and when), #442 and the zero-vendor-call proof of #372. The splat
viewer also waits for D29. Read at main `b948c28b` on 22 December 2026 from
imports and `policy/quarantine-candidate.json`.

## What must still be readable

`worker/test/legacy-provider-read.test.ts` takes the retired providers' rows out
of the price table, sets no provider key and records every `fetch`, queue send
and `AI.run`. With none recorded, it shows that:

- a legacy scene opens with its generated asset and its world, and both files are served byte for byte;
- every job list and job page still shows the provider and the credits charged. The price of a new run is `null`, not zero;
- an old price-card version loads and the receipts that name it resolve.

It covers the Worker's responses. It does not render the world or asset in a
browser, and it does not delete the adapters, so the change that deletes them
must run it again. The test names the `env.AI` binding to record model calls, so
the advisory provider scan lists it. That line leaves with the binding.

## Blockers found

1. **A breakdown written by a model cannot be opened without the Workers AI price rows.** `response()` in `worker/routes/breakdown.ts` quotes a new run on every read, and `priceFor()` answers 400 when the row is gone. The change that removes the rows must let the read report an unavailable price. The last test in the file pins today's behaviour.
2. **`worker/services/generation.ts` also holds `storeAsset()`,** which `worker/routes/assets.ts` uses for uploads. Move it before deleting the Workers AI code around it.
3. **`scripts/security-smoke.test.mjs` imports `server/auth/twitter-strategy.ts`.** Deleting `server/` removes the subject of that check, so its removal needs to be stated in the pull request.

## Proposed deletions

| Path | Condition | Note |
| --- | --- | --- |
| `worker/services/meshy.ts`, `tripo.ts`, `worldlabs.ts` | D16, #442, #372 | `tripo.ts` is also imported by `worker/queue.ts` and `worker/routes/parts.ts`. `worldlabs.ts` is also imported by `worker/test/worlds.test.ts` |
| Workers AI calls in `worker/services/generation.ts`, `breakdown.ts`, `sceneCommands.ts` | D16, #442 | Only the calls. See blocker 2 |
| `server/services/aiGeneration.ts`, `videoAnimation.ts` | D16 | `aiGeneration.ts` is used by `server/routes.ts` only |
| The rest of `server/`, `script/build.ts` | D16 | Also `tsconfig.json`'s `server/**/*`, the legacy scripts in `package.json` and `.replit` |
| RunPod submission in `worker/services/sam3d.ts`, `gpu/sam3d/handler.py`, `test_handler.py` | #31's replacement merged | Keep the version-2 host contract |

Packages imported only by `server/` or `script/build.ts`: `axios`,
`connect-pg-simple`, `drizzle-zod`, `express`, `express-session`, `memorystore`,
`passport`, `passport-google-oauth20`, `passport-local`, `passport-twitter`,
`pg`, `sharp`, `stripe-replit-sync`. Their `@types` packages go with them.
Re-check each at the time of deletion.

## Proposed to stay

| Path | Reason |
| --- | --- |
| `worker/services/adapters.ts`, `providers.ts` | Registers. Only the retired rows leave |
| `worker/services/pricing.ts` | Only the retired rows leave. Charged credits are stored on each job, not read from here |
| `shared/pricing/` | Versioned rate cards and receipts must stay readable. `cloudflare-rates.ts` is a stored version |
| `worker/db/rows.ts`, the job routes, `worker/routes/assets.ts` | Read paths of legacy jobs and assets |
| `shared/world.ts`, the world inspector and the Spark viewer | Legacy worlds. No change before D29 |
| `gpu/sam3d/pose.py`, `benchmark.py`, `test_pose.py` | Reused by #31 |
| `worker/test/sam3d.test.ts`, `image-layout.test.ts` | Named by #31, not to be edited by #453 |
| `provider-enqueue`, `provider-resilience`, `duplicate-delivery`, `job-cancel` tests | They use a vendor as the example but test the queue, retries and cancellation. Move them to a neutral test adapter instead of deleting them |

The test files were sorted by what they import, not by reading every case. The
final lists belong in #453 with the change that deletes the files.
