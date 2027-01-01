# What happens to a request's credits (#360, #547, #361)

**Everything paid is off.** Images have no approved price or spend limit
(`priceTable`, `spendCeiling`). Objects and worlds are refused by `studioJobs`
in `worker/services/pricing.ts`. No account has funded credits. This describes
what the code does once the owner approves those, and what they must still decide.

## The ledger

Every movement of credits is one row in `credit_ledger` (migration 0073). Rows are
never changed, replaced or deleted; the database refuses it. Writing the row is all the code
does. Triggers in the same transaction update the rest:

| Table | Holds |
| --- | --- |
| `credit_ledger` | What happened: a grant, a top-up, a settlement, a release, an expiry, a refund, a lost dispute, an adjustment. Each names the one event that caused it, and an event counts once for all accounts |
| `credit_lots` | Each amount received, what is left of it, when it expires, and the payment behind it |
| `credit_postings` | Which lot each row added to or took from |
| `workspace_credit_wallets` | Running totals, so a balance or a reservation does not read the history |

- **Order:** a charge uses the credits that expire first, then the oldest. A refund
  takes from its own payment first.
- **Expiry:** checked before every reservation and balance, and hourly. Credits that a
  reservation made before the expiry may still need stay until that job is settled,
  then expire. Credits that had already expired when it was made do not count for it. A job that runs past the end of the month keeps its credits.
- **Debt:** credits that were already spent when their payment is taken back. New paid
  work is refused (402 `debt`) until new credits have covered it.
- **Disputes:** while one is open in `credit_disputes`, new paid work is refused (402 `frozen`).
  A dispute changes once, when it is decided; the database refuses anything else.
- **Deleted accounts:** wallets, reservations and the ledger do not go with the user.
  They keep the account's opaque id and no name, address or content.
- **Comparison:** `GET /api/admin/credits/reconciliation`, and once a day in the hourly
  timer, compares the ledger with the totals, the reservations and the jobs. It
  reports, and never corrects. An open dispute marked as won by hand is not found here:
  only Stripe knows the bank's answer. `GET /api/admin/credits/stripe-comparison`
  does the same for Stripe, over the last 1 to 29 days, and once a day over the last two. It finds a payment whose
  webhook never arrived, a refund the bank sent back or a dispute that opened or ended without our knowing, a
  ledger row Stripe does not know, another amount, and `paid-without-credits`: money that arrived and gave
  no credits, for example for a pack that is not in the list, or before credits were turned on. It is off until
  credits are granted for money. It reads Stripe's event list, so a restricted key needs read access to events.
- **Expected lines:** a finished result that could not be put in the scene keeps its credits for up to
  7 days of tries. Until then the comparison lists it as `finished-job-not-settled` (after 2 hours) and
  `reserved-for-over-a-day`. `GET /api/admin/credits/held` shows it as `notPlaced`, with `returnsAt`.

What a person sees: `GET /api/billing/credits` (balance, reserved, lots, debt) and
`GET /api/billing/credits/history`, and one month at a time with
`GET /api/billing/credits/statement?month=2026-12` (`&format=csv` for a file). A month with more than 20,000 movements is refused, not cut off. A refund that the bank rejected before any credits were taken is not shown. Settings and More read the first two through one hook,
`client/src/hooks/use-credit-account.ts`; the answers are typed in `shared/credit-account.ts`. An admin can add or take back unused credits, once
the owner approves a limit (`adjustmentLimitCredits` in `credit-policy.ts`; none is).

## Credits from payments

`services/stripe-credits.ts` turns signed Stripe events into ledger rows. Everything the
owner has to decide is in `services/credit-policy.ts`, where null means undecided: no
monthly credits are granted and nothing is sold until those values exist.

| Stripe event | Effect | Counts once per |
| --- | --- | --- |
| `invoice.paid`, first or renewal | The plan's monthly credits. Not for a trial at zero or a change of plan in mid-month | invoice |
| `checkout.session.completed` or `async_payment_succeeded`, paid | The bought amount, if amount, currency, pack and account all match | payment |
| `refund.*`, succeeded | Takes back the same share of the credits as of the money, less what already expired | refund |
| `refund.*`, failed | Gives those credits back | refund |
| `charge.dispute.*` | Open: no new paid work. Lost: takes the credits back. Won, prevented or closed another way: nothing | dispute |

- **The return page grants nothing.** Only a signed event does, and only in the Stripe
  mode (test or live) of the Worker's own key.
- **What the return page says.** Stripe returns to `/settings?purchase=<its id>`, or
  `?purchase=cancelled`. `GET /api/billing/credits/purchases/:sessionId` then answers, for the account
  that started the purchase only: `added` (the ledger row exists), `confirming`, `failed` (a delayed
  payment did not go through) or `not_paid`. It asks Stripe each time and writes nothing. The page asks
  again for about two minutes, then only by hand. A payment that was refused for its amount or
  account (`Stripe credits:` in the log) stays `confirming` with `paid: true`: an operator has to look
  at it, and the page then says that the credits have not been added and names support.
- **One customer per account.** Starting a purchase makes the account's Stripe customer if it has none
  and stores it first, so two payment pages opened side by side both belong to it. A restricted Stripe key therefore also needs to be able to write Customers.
- **Where credits are sold.** Settings and Plans show **Add credits** only while
  `GET /api/billing/credits/top-ups` lists a pack. Now it lists none, so both say "Credits are not on sale yet."
- **Whose credits:** the account linked to the Stripe customer, or the one our checkout
  named if that account has no other customer. Anything else grants nothing.
- **Order:** a refund, dispute or invoice that arrives before what it depends on is
  answered 503, so Stripe sends it again. Search the log for `Stripe credits:`; those
  lines carry Stripe ids and no personal data.
- **Older and newer events:** since the Stripe API of March 2025 an invoice event no longer names
  the plan or the payment. Both are then read from Stripe, so the key needs to read prices and
  invoices. If Stripe does not answer, the event is refused and comes again.
- **Disputes that end without a decision** are logged. Stripe's prevention refunds the buyer; check that
  the refund event came and took the credits. This has not been tried against Stripe.
- **Tax:** the price of a top-up is checked before tax, and what was paid is recorded with tax. Stripe
  states a refund with tax too, so half the money back takes half the credits. Tested with synthetic
  events only, not with Stripe Tax.
- **Known limits:** a dispute that is lost and later won keeps the
  credits taken. One that is won and later lost takes them but stays "won", and reconciliation reports it.
- **Before going live,** the webhook in Stripe must also send `invoice.paid`,
  `checkout.session.async_payment_succeeded`, `refund.created`, `refund.updated`,
  `refund.failed`, and `charge.dispute.created`, `.updated` and `.closed`.

## Several jobs at once

The credits of every job of a run are reserved before the first is saved, and its jobs are saved
together: all of them or none. A job that was not saved gives its credits back.

## States

A reservation is one row in `workspace_credit_reservations`. It is **open** until
it is **settled**, and it is settled once.

| Step | Image | Studio job (object, world, split) |
| --- | --- | --- |
| Reserve | Under the confirmed operation id, before anything is saved | Under the job's id, before its row is written |
| Refused: no price, no limit, no funds, over the limit | Nothing saved, sent or charged | The same. A run of several objects (Dress all, Retry failed, Apply, an approved proposal) is refused as a whole when its price is not the one shown, or the balance or the limit cannot cover it |
| A run fails half way all the same | – | The answer names what started, and what did not with its reason. Sending the run again starts only the rest |
| The same request again: a lost answer, a reload, or several at once | The first result, or that it is not known yet | The first job. Its id comes from the operation, so there is one reservation. For Dress all the operation is the request itself: the same object, size, prompt, quality and provider is not paid again while a result is being made, is there, or is unknown. A World request carries an operation id too, and the same World is not made twice while an equal request runs. Regenerate makes another on purpose |
| The image service clearly refuses: one of Workers AI's [documented](https://developers.cloudflare.com/workers-ai/platform/errors/) 4xx codes, except timeout (3007) and aborted (3008) | Settled at zero at once, and not counted towards the limit. Any other error, including AI Gateway's own, stays **held**. Keep automatic retries off on the gateway: the last answer would not say what an earlier try did | – |
| The reply is saved, but the chat or project cannot be marked as updated | A normal reply, full price | – |
| Row not written, or another request already made the same retry | – | Settled at zero |
| Submit | Once per operation id | Only with an open reservation; one delivery wins |
| Already queued without an approved price or a reservation, for example by an earlier release or replayed from the dead-letter queue | – | Refused before any provider call and never retried: the job ends as failed with the reason. A reservation it did hold is settled at zero |
| Provider refuses, or the job never leaves the queue | – | Settled at zero |
| Usable result stored | Full price | Full price, after the result is in the scene |
| The chat reply is saved, but the database's answer is lost | The reply is looked up by its id. Saved: a normal reply, full price. Not saved: the image is removed, zero, counts towards the limit. If that cannot be known either, the image is kept and the credits are **held** | – |
| A World request is refused | – | The scene is not changed, and a World that is being made goes on |
| The World, part or structure is locked meanwhile | – | The result is still filled in, and charged. The lock stays on, and a locked part keeps its place |
| The World is removed or replaced while it is being made | – | The provider's final answer is awaited. Then zero, counts towards the limit, and no file is kept |
| The object of a finished result is gone, or has another model or World, when it is put in the scene | – | Zero, counts towards the limit, and no file is kept |
| Putting the result in the scene is interrupted, the scene does not answer, or other edits land at the same moment | – | Still reserved, and tried again. A result that had arrived is not written twice, and a later attempt keeps the placement a person set since. If the scene's history no longer reaches back that far, everything already placed is kept. A result the scene refuses fails the job: zero, and no file is kept |
| The same, left by a release before this one | – | Never failed. Put in the scene from the stored files, unless the scene or its history shows it had arrived |
| Its scene or project is in Recently deleted by then | – | A result that had arrived is charged, and its files are kept. Any other stays reserved and is looked at every hour: restoring the scene delivers it, deleting the scene for good settles it at zero and keeps no file |
| Five tries fail | – | The job stays succeeded and still reserved, its files are kept, the reason is stored on its row and shown, and it is logged. The hourly sweep tries once more each time. If its object is given another model or World by then, it is never delivered and never charged: it stays reserved until the next row, and Held credits says that it was made but is not in the scene |
| The tries have failed for 7 days | – | One last try. A minute later, unless it did arrive: zero, counts towards the limit, no file is kept, and the job ends as failed with the reason. See [below](#results-that-cannot-be-put-in-the-scene) |
| Provider's final answer is a failure, or the files cannot be stored | Zero, counts towards the limit | The same |
| Cancelled before it is sent, or the provider refused it | – | Settled at zero |
| Cancelled after the provider accepted it | – | **Held** |
| No final answer: lost response, interruption, timeout, or a key, price, clearance or policy that changed | **Held** | **Held** |

## The price a person confirms

An object or World that starts from a picture has its own price (`reference: true` in
`priceTable`). There is none, so it is refused, also once the other prices are approved. The
price is one number with two uses: what the person pays, and the estimated cost that the
spend limit counts.

Every paid Studio request carries `prices`, one `{ credits, provider }` for each paid item in
order, as the page showed them. Without them, or when one is not the current price and provider,
nothing starts: 409 with `details.reason` `confirmation_required` or `price_changed`, and
`details.prices` with what holds now. A retry repeats the job's own provider and quality.

A split, a layout from an image and a breakdown also take `operationId`, a new id for each
action. Send the same id again only when no answer arrived: the first job or breakdown comes
back, and nothing is charged again. `client/src/lib/paid-request.ts` does this for the split,
layout and breakdown buttons; Dress and World keep their own id.

## Breakdowns and typed commands

Reading a script into a breakdown is one call to a model, without a job row (#1079). Starting one
and trying a failed one again both need `prices` and `operationId` wherever work is charged.
Without an approved price and spend limit it is refused before anything is stored.

| Ending | Credits |
| --- | --- |
| A usable breakdown | Full price |
| An answer nobody can use, or a run that was replaced meanwhile | Zero, counts towards the limit |
| Refused before the model was called | Zero |
| No answer | **Held** |

The same id for another brief is refused with `operation_reused`. An open reservation from a call
that got no answer is under [Held credits](#held-credits), with the model service that has the record.

A typed command is read by free rules. The model that could read the rest has no price and nothing
charges for it, so it is never called while work is charged.

## What Queue shows

Each job in Queue carries `charge`, from its reservation: `none`, `reserved`, `settled` or
`released`, with the credits and the reason (#1080). `none` means that there is no record, for
example for a job from before reservations; it is not shown as free. An image gets its row when
it has ended. It cannot be retried there. The row holds none of what the person wrote. Deleting its chat removes the
file and keeps the row.

## Paying for measured use

Work on Scenographist's own machines is priced by what it used. **No such price is approved, so none
can be quoted.** `GET /api/pricing` serves the list the Worker charges from; `metered` is null until then.

- **Prices** are in `shared/pricing/tariff.ts`. A price is never edited: a change is a new version. Every
  reservation keeps its version and is settled at it.
- **Readings** are in `usage_events`, once per attempt and unit. A node sends them inside its signed result.
  A changed number breaks the signature, and a reading longer than the attempt is refused. A signed-in
  person cannot send any. Nodes do not send readings yet.
- **The charge** is the readings of the accepted attempt, up to the reserved amount. The tariff says who
  pays for failed attempts. All work counts towards the spending limit of everyone together. For the person
  it counts only up to the reserved amount. **Owner decision:** whether failed work the operator pays for should
  count on the person's own limit at all.
- **The limits of a quote.** A metered quote states the most one attempt may use of each unit, and the reserved
  amount covers that. A reading above it is not charged: the credits stay held for an admin. A quote for a price
  version that does not exist, for two models, or without a limit for a unit is refused.
- **Published prices** have a digest in `worker/test/usage.test.ts`. A price changed without a new version fails CI.
- **A missing reading** keeps the credits reserved. It is never read as zero. An admin sees it under held credits.
- **A lease that runs out for good** also stays held, because no node said how it ended.

### Plans with several steps

`worker/services/plan-credits.ts` reserves, settles and releases each step under `plan:<plan>:<step>:<attempt>`.
It reserves all the steps it is given, or none, and a refusal uses up no step. `releasePlanStep` is for a step
that never ran, `failPlanStep` for one that ran without a result: its cost counts towards the limits. Each call may be repeated. A step whose provider outcome is
unknown must be left reserved.

### Before the first metered job

Three things are not built, because nothing can reserve metered credits yet:

- An admin can settle a held reservation only at its full price or at zero, and only when its quote id starts
  with `generation.`. A measured job needs an amount in between.
- If the Worker stops after storing the last reading and before settling, nothing tries again. The credits stay
  held until the node repeats its result or an admin settles them.
- Nodes do not send readings.

## Held credits

- They stay reserved, and are never returned or
  charged because time passed. The one exception is a finished result that could not
  be put in the scene, described below. There is no expiry on purpose: a pending
  reservation older than 15 minutes is *shown* (Settings, the admin recovery
  report, the Held credits screen), not released.
- A Studio job that is still queued or running is not held, however long it takes.
- For their own account they count towards the spend limit however old they are. Towards the
  limit for everyone they count in the period in which they were reserved, like all other
  credits, so one account's held credits never stop the others for good.
  Held credits without a recorded time (reserved by a Worker from before migration 0048) count
  only for their own account. Once settled, what they cost counts for everyone without end,
  because nothing says in which period it fell.
- An admin settles one from the provider's own records, never their own account's
  ([super-admin.md](super-admin.md#credits-left-reserved)). A job that still settles, delivers
  its result or returns its credits by itself is not for an admin: the screen says why, and
  from when it can be settled if it is still held.
- A held job cannot be retried or regenerated, also after an admin settled it.
  A person can still start separate new work on the object.
- A split or a layout records its cancel as a failure, without saying whether it had been
  sent, so its credits are held too.
- A job whose row was deleted while its credits were open stays held, because
  nothing is left that proves what happened.

## Results that cannot be put in the scene

The owner decided on 27 December 2026 that these credits go back by themselves after
7 days of failed tries.

- The 7 days start at the first failed try to put the finished result in the scene. The
  job's own object keeps that time. For a job that failed under an earlier release they
  start at the first failed try after this one.
- Time in Recently deleted does not count: the scene can still be restored, and the result
  is then put in it. Until then the credits stay reserved, as before.
- They are never returned while the job is being made, or when any scene of the person, its
  history or a take names one of the files, also in Recently deleted. A result used only in
  another scene has no return time. The tries to put it in its own scene go on, and it is
  charged if one succeeds. An admin can settle it 8 days after the first failed try.
- The settlement and the job's ending are one transaction, so an admin and the job cannot
  both settle, and an admin's charge never loses its files.
- The hourly sweep starts the last try, so the credits go back within about an hour of the time
  shown under Held credits. An admin can settle them a day after that time, if they are still
  held then.

## If a step is interrupted

`reconcileWorkspaceJob` settles only when the job's stored row proves the ending,
in the same statement that writes the settlement. A repeat, a second settler, an
older message or another account's job of the same id changes nothing. If the
settlement itself fails, the job's result stands and the hourly sweep
(`sweepJobCredits`) repeats it 15 minutes after the job ended. The sweep leaves
every unresolved job alone.

## Before Studio jobs can be offered

Built and tested here: reservation, settlement, limits, holding and recovery. Not built:

- **Resuming a held job** once an admin has settled it.

Owner decisions:

1. Prices for objects, worlds and splits, and separate ones for objects and worlds that start
   from a picture (P30 in [platform-owner-decisions.md](platform-owner-decisions.md)), and the spend limit per account and in total.
2. Whether a provider's failure is free to the person, as built here and for images.
3. Whether one or two people settle held credits ([settlement-approval.md](settlement-approval.md)). Worlds cost up to 124 credits, so the reason given there for one person, one small fixed price, no longer holds once worlds are sold.
4. Whether hosted providers are allowed at all (D1 in #439).

**Going back past the ledger.** The release before migration 0073 still gets the right
balance, reserves and settles, but it knows nothing of expiry, debt or disputes. Stop
paid work first (`studioJobs.approved = false`, no image price).

**Going back.** Set `studioJobs.approved` to `false`: new jobs stop, and jobs already
accepted still finish and settle. A release without this code settles nothing, so
settle or list open reservations before returning to one.
