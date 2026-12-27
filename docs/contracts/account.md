# Account, plan and billing: what the interface gets from the server

For the new Plans, account, Studio, generation and Renders screens. `worker/test/account-contract.test.ts`
calls every route below and fails when an answer no longer has these fields. The refusals, and
`pendingCheckout: "confirming"`, are checked where they are made: `billing-checkout-guard`, `stripe-credits`,
`generation-authorization`, `job-credits`, `account-protection`, `account-deletion` and `mcp`, all in `worker/test/`.

**Three rules**
- Show only what the server says. `null` means unknown or undecided: show nothing, never zero.
- A redirect back from a payment page proves nothing. Read the routes again.
- Branch on `details.reason`. The `error` text is for people and may change.

Amounts: a **credit** is what people see. A **microcredit** is a millionth of one. Every answer that uses
microcredits has `unit: "microcredits"`. Model tokens are never credits.

## Where each number comes from

| On screen | Route | Fields |
| --- | --- | --- |
| Current plan | `GET /api/account/entitlements` | `plan`, `name`, `source`, `until`, `period` |
| A failed payment | the same | `source: "grace"`; `until` is when the plan ends |
| "Ends on" after cancelling | the same | `source: "subscription"` with `until` set |
| What the plan includes, and use | the same | `entitlements[]`: `label`, `state`, `limit`, `used`, `resetsAt`, `text`. Skip `state: "undecided"` |
| Payment pending | `GET /api/billing/status` | `pendingCheckout`: `none`, `open`, `confirming`, `unknown` |
| Balance | `GET /api/billing/credits` | `status`: `funded` or `unfunded`; `available`, `reserved`, `spent`; when funded also `held`: `count`, `items[]` |
| History | `GET /api/billing/credits/history?before=` | `items[]`: `kind`, `microcredits`, `at`, `jobId`, `expiresAt`; `nextBefore` |
| Monthly statement | `GET /api/billing/credits/statement?month=2026-12` | `opening`, `closing`, `movements[]`, `work[]`, `ended`. Add `&format=csv` for the file |
| Credits to buy | `GET /api/billing/credits/top-ups` | `offered`, `reason`, `packs[]`, `expiresAfterDays`. Hide the button unless `offered` |
| Prices of work | `GET /api/pricing` (public) | `fixed.approved`, `fixed.prices`, `metered` (null until approved) |
| What can be used here | `GET /api/capabilities` | [capabilities.md](../capabilities.md) |
| Charge of one job | `GET /api/jobs/tree`, `GET /api/generate/jobs/:id/detail` | `charge.state`: `none`, `reserved`, `settled`, `released`; `charge.credits`; `charge.reason`. In the tree: `scenes[].jobs[].charge` |
| Storage | `GET /api/account/storage` | `usedBytes`, `uploadingBytes`, `limitBytes`, `byCategory`, `asOf` |
| Take data away | `GET /api/account/export` | `records.url`, `files[]`: `url`, `files`, `bytes` |
| Delete the account | `GET /api/account/deletion` | `available`, `reason`, `graceDays`, `confirmWith`, `unusedCredits`, `pending` |
| Tokens | `GET /api/tokens` | `allowSpending`, `spendLimitTotal`, `spendLimitDay`, `spentByToken` |

Signed-in devices (`GET /api/account/sessions`) are in #1503, which is not part of this branch.

## Paying for work

Every paid button sends `confirm: { credits, operationId }`: the price on the button, and a new id for
each press. **Studio buttons do not send it yet, so paid Studio work is refused until they do.** The
answers are in [credit-lifecycle.md](../credit-lifecycle.md#one-press-one-charge).

The command rail is the exception. `POST /api/scenes/:id/commands` takes the price as `guard.credits`, next to
`guard.operationId` and `guard.baseRevision`.

Keep the id when no answer came, on any 5xx, and on `already_submitted`. Take a new one after every other
answer, and after `already_finished`.

After a press, a job's credits are `reserved`. They become `settled` once the result is in the scene, or
`released`. Reserved credits that stay can only be settled by an operator. Say "still being checked".

## Refusals

| Status | `details.reason` | Say |
| --- | --- | --- |
| 403, 429, 413 | `not_included`, `plan_limit` | What is limited. With `upgradeTo`, name that plan; with `resetsAt`, when it starts again ([plans.md](../plans.md#the-refusal)) |
| 402 | `unfunded`, `insufficient`, `debt`, `frozen` | The account cannot pay for this |
| 409 | `confirmation_required`, `price_changed` | Show `details.credits` and ask again |
| 409 | `already_submitted` | The first press is still running: look in Queue |
| 409 | `already_finished` | The first press has ended. Look at its result before pressing again |
| 409 | `operation_reused` | A mistake in the page: the id belongs to another request |
| 409, when buying credits | `frozen`, `top_up_count`, `max_balance` | A payment is disputed; too many purchases in 24 hours; the balance would be too high. Nothing was charged |
| 429 | `spend_ceiling` | The spending limit is reached |
| 429 | `sign_in_wait` | Wait `retryAfter` seconds |
| 429 | none | Too many requests: wait for `Retry-After` when there is one |
| 503 | `price_missing`, `ceiling_missing`, `setting_missing` and others with `details.capability` | Not available here yet. Nothing was charged |
| 403 | `account_deleting` | The account is being deleted. Offer to cancel |
| 403, in a connected app | `token_spend_limit`, `token_ended` | Not seen in the browser. The app gets a tool error with `violations.reason` ([account-protection.md](../account-protection.md#spending-limits-for-tokens-1264)). The proposal waits here for the person |

## Deleting an account

1. Read `GET /api/account/deletion`. Hide it, or explain, when `available` is false.
2. When `unusedCredits` is above zero, say that they are lost.
3. Ask for the words "delete my account", and a password when `confirmWith` is `password`.
4. `POST` it. 202 ends the session: go to sign-in and show `deleteAfter`.
5. When `GET /api/auth/user` has `deleteAfter`, show one screen: the date and a cancel button.
6. After cancelling, `subscription: "ends"` means the plan will not renew: offer the billing page.

More in [account-deletion.md](../account-deletion.md).

## Not available, and not to be shown

Signup credits, invoices in the app, low-balance notices, email verification, suspended accounts,
organisations and shared credits. Each waits for an owner decision.
