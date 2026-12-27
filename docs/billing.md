# Billing: Stripe webhooks and the unconfigured state

## Plans and what is on sale

`shared/plans.ts` holds the plans' names, order, words and whether each can be chosen. The landing page,
Settings and `/settings/plans` read it. A line may only say what the app does today. Prices come from
Stripe; the client holds none.

Production is not open. `planOnSale` (`shared/billing-sale.ts`) keeps it out of the buttons and sign-in
links, and `POST /api/stripe/checkout` refuses its price with 400, also for a checkout started before the
plan was closed. People who already have Production keep it, the billing portal and their webhook updates.

Two ways to Production are outside this code. The owner closes them in Stripe:

- Take Production out of the plans a customer may switch to in the billing portal's settings.
- Expire open Production checkout pages, or wait: a page already open can be paid for up to an hour.

Right after the release, also look for checkouts it left unfinished. The app allows one unresolved checkout
per account, so a Production one also blocks Studio (409):

1. In the R2 bucket, list `billing-checkouts/` and open the records whose `priceId` is the Production price.
2. If `session` is filled in, expire that session in Stripe, unless it is already paid. After that the
   account can buy Studio once the record's `expiresAt` has passed.
3. If `session` is null, Stripe's reply was lost and the record never clears by itself. Find the account's
   Checkout session in Stripe by its `userId` metadata and expire it if it is open. Delete the record only
   when Stripe shows no open or paid session for that account; otherwise a second payment is possible.

**Owner's decision, 26 December 2026:** trial price for Studio is $29 a month with 500 tokens. Extra tokens:
100 for $6, 500 for $30, 1,000 for $60. Production waits until teams exist. Nothing charges until payments
are fully tested in Stripe test mode. What each paid action costs, the spending limit and tax are not decided.
No plan gives tokens yet, so no screen shows these amounts. `POST /api/projects` refuses a project level
above the account's plan, but the level changes no tool yet.

## Webhook replay and ordering (#132)

`POST /api/stripe/webhook` verifies the `Stripe-Signature` header (any of the
`v1` signatures matches; 5-minute tolerance), then:

1. Rejects an event without an `id` or `type` (400).
2. Answers `{ received: true, duplicate: true }` without side effects when the
   event id is already in `stripe_events`. Stripe redelivers events, and an
   operator can resend one from the dashboard.
3. Claims the event id and applies its one account mutation in the same D1
   transaction. The update is conditional on that receipt being newly inserted.
   A concurrent duplicate cannot repeat the account write. If either write or
   the transaction commit fails, both roll back and the response is 500, so a
   later retry can process it without leaving a partially applied plan.
4. Orders subscription changes by the event's `created` time against
   `users.subscription_event_at`; see the next section for equal timestamps.

## Delivery order and events before linking (#472)

Stripe does not deliver in order and `created` has one-second resolution.

- A strictly newer subscription event is applied; a strictly older one is
  ignored. Neither reads Stripe.
- A tie between dated events is never settled by arrival order. When events
  with the same `created` (or an undated event against a dated account) say
  different things, the Worker reads the customer's subscriptions back
  (`GET /v1/subscriptions?customer={id}&status=all&limit=100`, the only Stripe
  call the webhook makes, at most once per customer per delivery) and stores
  the plan they give: a paying (`active`/`trialing`) subscription over one that
  is not, then the higher tier, then the newer subscription. The tying events
  may name different subscriptions (one cancelled, one started); update then
  delete and delete then update end on the same plan either way. If the read
  fails, returns nothing, more than one page, or another customer's
  subscription, or the customer id is not shaped like `cus_...`, the response
  is non-2xx, no receipt is written and Stripe retries. A tying event that
  repeats the stored plan changes nothing.
- Limits. Only ties are reconciled: a strictly newer event still wins outright,
  so the stored plan follows the latest event even for a customer with two
  subscriptions (#123 guards against creating a second one). An event with no
  `created` against an account that has never stored one is applied on
  arrival, as before #472; Stripe always sends `created`, so this is reachable
  only with synthetic events.
- A subscription event whose customer is not linked to any account, and which
  carries no usable `metadata.userId`, is stored in `stripe_pending_events`
  with its receipt (`{ received: true, pending: true }`). The delivery that
  links the customer (`checkout.session.completed`, or a subscription event
  carrying the user id) applies the pending events by the same ordering rules
  and deletes them in the same transaction. Pending rows are pruned after 30
  days.
- Every write after the receipt is conditional on this delivery's claim token
  (`stripe_events.claim`), and the receipt itself is written only if the account
  row and pending events are still what the delivery was planned from;
  otherwise it is planned again (four attempts, then 503 and Stripe retries).
  One event has one effect; a replay has none and makes no Stripe call.

Migration `0024_stripe_pending_events.sql` is additive (a table and a nullable
column) and must be applied before this Worker is deployed. Rollback: redeploy
the previous Worker; it ignores both, and rows still pending are not applied.
`worker/test/billing-order.test.ts` covers this with locally signed synthetic
events and a stubbed Stripe read, including an account row or pending event
that changes between planning and commit and the 503 after four lost races.
It was not checked against a Stripe account.

Before deploy (owner): the first two events of a normal checkout
(`customer.subscription.created` as `incomplete`, then `.updated` as `active`)
often share a second, so the read above is on the common path. Confirm that
the deployed `STRIPE_SECRET_KEY` is set and, if it is a restricted key, that it
can read Subscriptions. Without that the tying delivery answers 502/503 until
Stripe stops retrying and the account stays on the free tier. Migration number
0024 must be unique when this merges; renumber if another branch lands a 0024
first.

Ledger rows older than 30 days are pruned as new events arrive; Stripe stops
retrying well before that.

Migration `0018_stripe_event_ledger.sql` is additive (a new table and a
nullable column). Rolling back the Worker leaves both unused.

## When Stripe is not configured

Without `STRIPE_SECRET_KEY`, `/api/stripe/products`, checkout and the portal
answer 503. The landing page, Settings, Plans and the post-sign-in checkout runner then
say "Payment is unavailable: billing is not set up yet. Nothing was charged." (`BILLING_UNAVAILABLE_MESSAGE`, `client/src/lib/plan-checkout.ts`). Settings paid-plan
buttons stay disabled. Landing links still lead through sign-in, preserving
#123's plan-intent flow; the post-sign-in runner refuses to start checkout when
products are unavailable. No checkout request is sent.

## Owner steps (not done by this change)

- Create test-mode products with lookup keys (#123) and set the test-mode
  secret key and webhook secret on a non-production environment.
- Send a test-mode `customer.subscription.updated` from the Stripe dashboard or
  CLI, confirm the stored plan changes, then resend the same event and confirm
  the response says `duplicate: true` and nothing changes.

## Independent validation and remaining dependencies (#132)

`worker/test/billing-atomic.test.ts` uses locally HMAC-signed synthetic events
with `livemode: false`; it is not a recording from an owner Stripe account.
It covers receipt-write failure, account-write failure, rollback and retry,
overlapping subscription and checkout-completed deliveries, a single account
write/receipt, unchanged plan timestamps on replay, and unconfigured products,
checkout and portal refusal before any outbound Stripe request. The actual
landing→sign-in-intent→runner→Settings path is exercised by
`tests/e2e/billing-unavailable.spec.ts` against the disposable unconfigured
Worker. Existing #123 guards against duplicate subscriptions and its price
lookup-key mapping remain unchanged. Dress tests continue to reconcile cost
previews, stored quote credits and retry rows; they do not measure actual
provider charges.

For this validation session, no owner-configured test key or webhook signing
secret was available in the environment or checked local configuration files.
Only the repository's explicitly synthetic test bindings were used. This says
nothing about external account configuration. No Stripe API/dashboard/CLI call,
real checkout, portal, payment or paid generation was executed. Owner test-mode
products/keys and the real account check above remain outstanding.

[Stripe documents duplicate deliveries and unordered events](https://docs.stripe.com/webhooks#event-ordering).
Event creation timestamps have second resolution; distinct events can share one.
The #132 change alone could not resolve same-second conflicting events or
missing timestamps; #472 (above) reconciles those against the subscription,
tested with a stubbed read only. Validate it with the configured test account
before treating webhook ordering as fully reconciled. Event mode is
identified by [the `livemode` field](https://docs.stripe.com/api/events/object).

[D1 batches commit their statements together or roll them back](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch).
This change uses PR #183's proposed `0018_stripe_event_ledger.sql` without adding
or altering a migration. The owner must approve that additive schema change
(the original issue requested none) and apply it before deploying either build.
Environment-specific admin readiness and generation-entry-point integration
remain blocked on #128's available contract; no readiness endpoint is invented.

## Payment being confirmed

`GET /api/billing/status` (#1082) returns the recorded plan and `pendingCheckout`, so every
device shows "Confirming payment…" for the same payment:

- `none`: no checkout, an expired one, or a plan change recorded since it began.
- `open`: started and not paid. Plans stay on sale; the checkout guard still allows one at a time.
- `confirming`: Stripe says it is complete and the webhook has not recorded a plan yet.
- `unknown`: Stripe or the stored attempt could not be read. The browser then uses its own
  ten-minute note, as before.

Stripe is asked (a read) only while an attempt is unsettled. Nothing is written.

## When the plan renews or ends

`GET /api/billing/plan` reads the caller's subscriptions from Stripe each time and stores nothing:
`renewsAt`, `endsAt`, `amount` (one month, smallest unit) and `currency`. `endsAt` replaces `renewsAt`
when the plan stops by the end of the paid month. If it is set to stop later, both are given: it renews until then.

- Every field is null when Stripe cannot be read, for the free plan, for an account without a customer
  record, while Stripe names another plan than the one recorded here, and while a change or a pause is
  planned in Stripe. Screens then show no date.
- `amount` is null when the next charge can differ from the plan's price: a discount, tax, more than
  one item, or a planned end.
- The date never comes from the credits: their expiry is not the renewal, and used-up credits are not listed.
- Changing or leaving a plan stays in Stripe's billing portal.
