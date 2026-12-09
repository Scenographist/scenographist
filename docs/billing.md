# Billing: Stripe webhooks and the unconfigured state

## Webhook replay and ordering (#132)

`POST /api/stripe/webhook` verifies the `Stripe-Signature` header (any of the
`v1` signatures matches; 5-minute tolerance), then:

1. Rejects an event without an `id` or `type` (400).
2. Answers `{ received: true, duplicate: true }` without side effects when the
   event id is already in `stripe_events`. Stripe redelivers events, and an
   operator can resend one from the dashboard.
3. Handles the event, then records its id in `stripe_events`. A failure before
   recording returns 500, so Stripe retries and the retry is not skipped.
4. Applies a subscription change only if the event's `created` time is not older
   than the last one applied to that user (`users.subscription_event_at`). An
   old `customer.subscription.updated` delivered late cannot undo a newer one.

Ledger rows older than 30 days are pruned as new events arrive; Stripe stops
retrying well before that.

Migration `0018_stripe_event_ledger.sql` is additive (a new table and a
nullable column). Rolling back the Worker leaves both unused.

## When Stripe is not configured

Without `STRIPE_SECRET_KEY`, `/api/stripe/products`, checkout and the portal
answer 503. The landing page, Settings and the post-sign-in checkout runner then
say "Payment is unavailable: billing is not set up yet", plan buttons stay
disabled, and no checkout request is sent.

## Owner steps (not done by this change)

- Create test-mode products with lookup keys (#123) and set the test-mode
  secret key and webhook secret on a non-production environment.
- Send a test-mode `customer.subscription.updated` from the Stripe dashboard or
  CLI, confirm the stored plan changes, then resend the same event and confirm
  the response says `duplicate: true` and nothing changes.
