# Which API routes the Worker tests execute (SCENO-INT-26, #606)

`api-map.ts` lists the tests that name a route. That is not execution: a route can be named in a
list, or stopped at sign-in before its own code runs. `route-execution.ts` runs the Worker suite
and notes each request that reaches a route's own handler.

```bash
node --import tsx scripts/intelligence/route-execution.ts --out routes.json
node --import tsx scripts/intelligence/route-execution.ts --verify routes.json --commit "$(git rev-parse HEAD)"
```

Run it from a clean checkout. It needs no network and takes about 8 minutes on four cores.
`--commit` makes `--verify` refuse a stale report, one of any other commit.
Exit 0: every Worker test file ran and passed. 1: written, but partial. 2: refused, nothing written.

## What counts

| State | Meaning |
| --- | --- |
| `succeeded` | the route's last handler ran and answered below 400 |
| `refused`, `failed` | it ran, and answered 4xx, or 5xx |
| `requested` | a request matched the route |

- **Inventory.** The routes come from `createApp()`, the app that is deployed, not from reading source.
- **The handler that ran.** `/x/price` also matches `/x/:id`. Only the route that answered is credited.
- **Checks are not the route.** With `post(path, limit, handler)`, a request that `limit` refuses is `requested` only.
- **Passing tests only.** Events from setup, from failed or skipped tests, or from an app a test built
  with other routes are discarded, and the number is reported.
- **Repeats add nothing.** Each test file appears once per route and state, however many requests it makes.
- **Missing evidence shows.** A test file that did not run, had no tests or only skipped ones, failed or left no record makes the
  report partial and is named. So does an unhandled error.

## Result at `0ac75045` (23 December 2026)

This is `main` at `74713d11` plus these scripts. 214 files, 2,576 tests, all passed. Digest `a29a152414851272`.

| Routes | |
| --- | --- |
| Registered | 217 |
| Succeeded in at least one test | 202 |
| Handler ran, but only refused or failed | 10 |
| Never requested | 5 |

217 is the number that `worker/test/access-matrix.test.ts` classifies from the same app.

Never requested: `GET /api/auth/twitter/callback`, `POST /api/fleet/v1/renew`, and `OPTIONS` on
`/api/oauth/token`, `/revoke` and `/register`.

Never succeeded: `GET` and `DELETE /api/mcp`, `GET /api/auth/twitter`, `GET /api/stripe/prices`,
`GET /api/stripe/products`, `POST /api/stripe/portal`, `POST /api/animate`, `POST /api/iterate`,
`POST /api/fleet/v1/claim` and `/complete`. Some of these exist only to refuse.

## Limits

- Execution only. It does not say that a test checks what the route did. Planting defects does (`mutation.mjs`).
- Status is what the handler returned, before any later middleware changes it.
- The report agrees with itself and names a commit. It is not signed, so to rely on one, run it again.
- It is not a CI step and changes no gate.

## Rollback

Revert the commit. Nothing else imports these files.
