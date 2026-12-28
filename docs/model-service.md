# Calling a first-party model

How the command rail and the brief breakdown will ask a model that Scenographist runs itself. Issues #1169 and #1170. **Nothing is connected.** No model, address, key or binding exists, and both features still answer 503.

## The contract

`docs/contracts/model-service.v1.json` is the contract, and `model-service-cases.v1.json` holds its shared cases. `Scenographist/model` keeps the same bytes in `contracts/model-service/`. Both repositories pin both SHA-256 values and run every case, so a change on one side fails the other's tests. Change it with one pull request in each repository. A change that an older reader would refuse needs a `v2`.

| File | Holds |
| --- | --- |
| `worker/services/modelContract.ts` | Request and response checks, signatures |
| `worker/services/modelSceneTools.ts` | The product's own answers to a model's scene questions |
| `worker/services/modelService.ts` | `firstPartyCommandModel` and `firstPartyBreakdownModel` |

## What the product keeps

- **Permission.** The route checks who owns the scene before anything is sent. The request names the account, project, scene and base revision.
- **Checking.** An answer must be signed, belong to these exact request bytes, name the expected model revision and stay in its budget. Each scene question comes with a receipt, which is worked out again from the scene the product froze.
- **Committing.** The rail plans the calls against the scene, and the person applies them. Apply plans again. A breakdown stays a draft.
- **No substitute.** A fixture answer is refused where a model is expected, and there is no second provider.

| What went wrong | Status |
| --- | --- |
| No service, busy, another model loaded, out of time, refused | 503 |
| Unsigned, malformed, for another request, or a receipt that does not hold | 502 |

When the person leaves or time runs out, the product closes the connection and also sends a cancellation. Neither proposing nor cancelling costs credits.

## Before it can be connected

1. The owner decides what may serve a model and where (#1183, #1184), and approves a model.
2. The service listens on its own machine only. A program beside it has to carry the Worker's request there. It is not written, and the three ways to do that have not been timed against each other.
3. `wrangler.toml` needs the `enable_request_signal` compatibility flag, or a compatibility date of 2026-11-17 or later. Without it a Worker is not told that a person left. The time budget still ends the run.
4. The provider id has to be added to `firstPartyProviders` in `executionPolicy.ts`, which is empty on purpose.

## Undo

Stop passing the two functions to `createApp`. Nothing is stored by them.
