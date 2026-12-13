# Billing: Stripe webhooks and the unconfigured state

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
- A tie is never settled by arrival order. When events with the same `created`
  (or an undated event against a dated account) say different things, the
  Worker reads the subscription back (`GET /v1/subscriptions/{id}`, the only
  Stripe call the webhook makes) and stores that status and price. Update then
  delete and delete then update therefore end on the same plan. If the read
  fails, the subscription belongs to another customer, or the event names no
  subscription, the response is non-2xx, no receipt is written and Stripe
  retries. A tying event that repeats the stored plan changes nothing.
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
events and a stubbed Stripe read; it was not checked against a Stripe account.

Ledger rows older than 30 days are pruned as new events arrive; Stripe stops
retrying well before that.

Migration `0018_stripe_event_ledger.sql` is additive (a new table and a
nullable column). Rolling back the Worker leaves both unused.

## When Stripe is not configured

Without `STRIPE_SECRET_KEY`, `/api/stripe/products`, checkout and the portal
answer 503. The landing page, Settings and the post-sign-in checkout runner then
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
