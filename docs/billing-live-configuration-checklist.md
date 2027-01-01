# Before real payments: checklist

For the owner. **Nothing here has been run against Stripe.** The repository's tests simulate it.
Do parts 1 to 3 in a Stripe test account and an isolated staging environment. Keep keys, customer
data and Stripe objects out of public notes; record only Stripe ids.

## 1. Decide

| Decision | Where it goes | Issue |
| --- | --- | --- |
| Plan prices, and monthly credits | Stripe prices; `credits.monthly` in `shared/plans.ts` | #1303, #1304, #1130 |
| How long credits last | `monthly.lifetime`, `topUps.lifetime` in `worker/services/credit-policy.ts` | #1241 |
| Amounts for sale, purchases per day, highest balance | `topUps`, same file | #1239, #1244 |
| Spending limit for each account and for everyone | `spendCeiling` in `worker/services/pricing.ts` | #1129 |
| Refunds, disputes, who reviews differences | Written policy | #1243 |
| Tax and invoices | Stripe settings | #1242 |

An amount for sale must equal its Stripe price exactly, before tax. Otherwise a payment brings no
credits and is logged as "paid with another amount".

## 2. Set up

- **Products:** Studio and Production, each with one active monthly price whose lookup key is the plan name.
- **Key:** `STRIPE_SECRET_KEY` starts with `sk_` or `rk_`. A restricted key needs: write for Checkout Sessions,
  Billing Portal and Subscriptions; read for Prices, Products, Invoices and Events.
- **Webhook:** `POST /api/stripe/webhook`, with its secret (`whsec_`) in `STRIPE_WEBHOOK_SECRET`. Send exactly:

```
checkout.session.completed
checkout.session.async_payment_succeeded
customer.subscription.created
customer.subscription.updated
customer.subscription.deleted
invoice.paid
refund.created
refund.updated
refund.failed
charge.dispute.created
charge.dispute.updated
charge.dispute.closed
```

- **Portal:** `STRIPE_PORTAL_CONFIGURATION` fixes which plan changes the portal allows. Production is not
  on sale and the server refuses its checkout, so the portal must not offer it either
  ([billing.md](billing.md#plans-and-what-is-on-sale)).
- **Live switch:** a live key does nothing until `STRIPE_LIVE` is `"on"`. After that a test key is refused.

## 3. Test-mode run

After each step compare `GET /api/billing/credits`, `GET /api/billing/credits/history` and Stripe.

| Do | Expect |
| --- | --- |
| Subscribe | The plan changes; monthly credits arrive once |
| Resend that event | `duplicate: true`; nothing changes |
| Renew with a test clock | One more grant; what was left expires, except credits a running job holds |
| Buy credits, and close the page before returning | Credits arrive anyway |
| Open the return page without paying | Nothing arrives |
| Declined card, then one that asks for 3-D Secure | Nothing for the first; one grant after the second is approved |
| Refund half of a purchase, once without tax and once with it | Half of its credits go |
| Refund credits that were already spent | Debt; new paid work is refused until it is covered |
| Open a dispute, then lose it | Paid work pauses; then the credits go |
| Cancel in the portal | The plan stays until its end date |
| Turn the webhook off, buy, turn it on | `GET /api/admin/credits/stripe-comparison` names the payment until Stripe resends the event |
| At the end | That comparison and `/api/admin/credits/reconciliation` list no differences |

## 4. Go live, with separate approval

1. Apply the migrations, then deploy the Worker.
2. Set the live key and the live webhook secret, then `STRIPE_LIVE`.
3. Make one real purchase and refund it. Record the Stripe ids and both comparisons.
4. Check both comparisons daily for the first week. They also run by themselves and log differences by name and count.

## 5. Changing a key

- **Webhook secret:** Stripe can keep the old secret valid for up to 24 hours. Store the new one in that time.
- **API key:** first let open checkouts finish or expire. One started with the old key is blocked, not
  charged twice: compare it in Stripe before clearing it.

## 6. Stop or go back

- **Stop selling:** set `STRIPE_LIVE` to anything but `"on"`. The portal and webhooks keep working, so
  refunds and cancellations still arrive. Subscriptions that already run keep renewing.
- **Go back to an earlier Worker:** read [credit-lifecycle.md](credit-lifecycle.md) first. Reserved credits stay
  reserved; an earlier Worker may not grant credits, so stop selling first and resend missed events after.

[Webhooks](https://docs.stripe.com/webhooks) · [Repeated requests](https://docs.stripe.com/api/idempotent_requests) ·
[Test clocks](https://docs.stripe.com/billing/testing/test-clocks)
