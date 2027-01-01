# Plans: what each one includes (#1081, #1272, #1273)

`shared/plans.ts` is the only definition. The Worker enforces it through
`worker/services/entitlements.ts`, and the plan cards are written from it.
`scripts/ci/plan-definition.test.mjs` fails when another file lists the plans, decides by one
plan name, or writes out what a plan includes.

## Nothing is decided except the project modes

Every other value is `null`. That is on purpose: the numbers are for the owner
([#1304](https://github.com/Scenographist/scenographist/issues/1304), #1241, #1310).
The cards also carry a few words written by hand, in `planInfo`: read them again when a value
is decided. An undecided value is never shown on a card. What it means until then is written
beside each entitlement:

- **as before**: no limit from the plan. Limits for everyone still apply (four
  running jobs, `ACCOUNT_STORAGE_LIMIT_BYTES`, the spend ceiling, rate limits).
- **refused**: not offered. Monthly credits, seats and priority support.

Paid generation does not depend on this. It stays off until a price and a spend
ceiling are approved ([capabilities.md](capabilities.md)).

To decide a value, change it in `planMatrix`, change `PLAN_MATRIX_VERSION`, and get the
pull request reviewed. A number is a limit, `0` or `[]` means not included, and
`"unlimited"` means no limit from the plan. A value the code cannot use (a fraction, an
unknown name, or anything for an entitlement that is not built) allows nothing.

`jobs.running` and `credits.monthly` take only a number: the queue and an invoice cannot
deliver "unlimited". Decide `credits.monthly` together with `creditPolicy.monthly`
([credit-lifecycle.md](credit-lifecycle.md)); a test fails when a card would promise
credits that no invoice brings.

## A plan is not a project mode

An account has a plan. A project has a mode, chosen when it is created and kept when the
plan changes. They have the same three names. `project.modes` says which modes a plan
may start. That rule was already enforced, so it is the one decided entry.

## What is checked, and where

| Entitlement | Checked when | And again |
| --- | --- | --- |
| `project.modes`, `project.count` | A project or a new scene with its own project is made | In the insert |
| `generation.kinds`, `generation.quality` | Images, breakdowns, written edits, and every Studio job | When a queued job starts |
| `jobs.open` | Any job is queued. A run of several is refused before its first job when it does not fit. If another request takes a place in between, the answer names what did not start | In the insert |
| `jobs.running` | A queued job starts. Over the limit it waits | In the claim |
| `spending.credits` | Credits are reserved. It can only lower the ceiling for everyone | |
| `credits.monthly` | A paid invoice arrives ([credit-lifecycle.md](credit-lifecycle.md)) | |
| `storage.bytes` | A person uploads a file. The lower of the plan and the setting applies | |
| `export.kinds` | A package is requested. Packages already made can still be downloaded, shared and checked | |
| `connector.kinds` | A token is made, an assistant is approved, a Speckle connection is added or read ("other apps"), and **every call** | |
| `token.count`, `review-link.count` | One is made | In the insert |

"Retry all failed jobs" is not one run: each job is tried by itself and reported by itself.
When a command changes the scene and also generates, and another request takes the last
place in between, the scene change stays, no job starts, and the answer says so.

A review link of a deleted scene or project does not open and is not counted. Restoring
deleted work is never refused, so an account can end up over `project.count` or
`review-link.count`. It keeps everything, and only new ones are refused until it is under
the limit again.

The plan is read from the database each time, so a downgrade applies to the next
request, the next call by a connected app, and jobs that were already queued. A queued
job that is no longer allowed ends as failed and its credits are returned once.

Not built, so a value for them is refused: assistance model choice, context size, queue
priority, generations a day or month, seats, history length and support.

## The refusal

The same on every route, in `details`:

```json
{ "reason": "plan_limit", "entitlement": "project.count", "plan": "concept",
  "limit": 3, "used": 3, "upgradeTo": "studio", "resetsAt": null }
```

- `reason`: `not_included` (the plan does not have it, 403) or `plan_limit` (it is used
  up: 403, or 429 for jobs and 413 for storage).
- `upgradeTo`: the cheapest higher plan that is `open` and whose **decided** value allows the
  request, or null. It does not say that Stripe has a price for it; read the prices for that.
- A connected app gets it as a JSON-RPC error, code `-32001`, with the same `data`.
- An export or job already running is never stopped by a plan change.

## What the signed-in account sees

`GET /api/account/entitlements` gives the plan, its version, and for every entitlement
the limit and the use that the checks read. Show nothing for `"state": "undecided"`.
For `storage.bytes` the limit is the lower of the plan and `ACCOUNT_STORAGE_LIMIT_BYTES`, so it
can be a number while the plan's value is undecided. `text` is the same line as on the card. Types: `AccountEntitlements` in `shared/plans.ts`.

**Rollback:** revert the pull request. There is no migration.
