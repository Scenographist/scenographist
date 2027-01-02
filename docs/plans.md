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
| `jobs.day`, `jobs.period` | Any generation is accepted: Studio jobs and images | In the insert |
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
priority, seats, history length and support.

## The refusal

The same on every route, in `details`:

```json
{ "reason": "plan_limit", "entitlement": "project.count", "plan": "concept",
  "limit": 3, "used": 3, "upgradeTo": "studio", "resetsAt": null }
```

- `resetsAt`: when a count per day or period starts again. Null for other limits, and when
  Stripe has not yet said when the new period ends.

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

## Days and periods (#1274)

- A day is a UTC day. A period is the billing period Stripe reports, or the calendar month
  in UTC without a subscription. Each has its own row in `usage_counters`, so nothing has to
  run to reset a count.
- When a paid period has ended and the renewal event is late, the next period starts at that
  same second. The event then finds the count already under way.
- A generation counts when it is accepted, and stays counted if it fails, is cancelled or is
  deleted. Sending the same confirmed press again does not count twice. Use is counted for
  everyone, also while no limit is decided.
- Changing plan starts a new period. Scene breakdowns and written edits are not counted.

## When a payment fails, and when a plan ends (#1278, #1279)

| What happened | Plan |
| --- | --- |
| A payment failed (`past_due`) | Ends at once, or after `planRules.graceDays` from the **first** failure once that is decided (#1244) |
| Paid within those days | Kept, as if nothing happened |
| `unpaid`, `incomplete`, `paused` or cancelled | Ends at once |
| Cancelled for the end of the period | Kept until then. `until` has the date. Resuming clears it. If Stripe's event about the end never arrives, the plan ends three days after that date |

An account over its new limits keeps everything: work opens, exports and can be deleted.
Only adding more is refused. Nothing is deleted for being over a limit. For how long that
stays true is an owner decision (#1363).

`STRIPE_PORTAL_CONFIGURATION` (`bpc_...`, optional, not a secret) pins which plan switches
and proration the billing portal allows. Without it Stripe's default is used.

## Plans given by an operator (#1280)

A super admin can give one account a plan, or one value, for a number of days. It ends by
itself. It only adds: the higher of the given and the paid plan counts, the higher of two
limits, and both lists together. A number has no effect while the plan's own value is
undecided and means no limit. It brings no credits, and the account is not shown any. Every grant, removal and refusal has an audit row, and nobody can change their own.

**It is refused (503) until the owner sets `planRules.overrideMaxDays`** (#1314). Routes:
[super-admin.md](super-admin.md#plans-given-by-an-operator).

## Applying and undoing

Apply migration 0101 **before** the Worker: without it every plan check fails. Going back to
the earlier Worker is safe; it does not count use or apply an operator's plans meanwhile. It
also leaves `past_due_since` alone, so if a payment is made and fails again during that time,
the days of grace count from the first of the two failures.

When Stripe delivers a first failed payment after a second one, the days count from the
second. The person then has more days, never fewer.
