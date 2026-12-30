# Billing live-configuration checklist

> **Historical notice (22 December 2026, #440).** The line below about a 25% margin on
> Workers AI usage has no current use. Decision D1 in the register of #439 rules out
> hosted model, CAD and generation services. The Stripe checks still apply.

The owner runs these checks in an isolated Stripe test account and verified staging environment. Repository tests use mocked Stripe and synthetic wallets. Test and live credentials, Stripe objects and project data must stay out of public evidence.

- Confirm the staging session, Worker, D1 and private R2 bindings belong to the intended environment. Record presence of the Stripe API and webhook bindings without values. With either binding absent, verify Settings reports billing unavailable and checkout makes no provider request.
- Payment stays off, and Stripe is never contacted, unless `STRIPE_SECRET_KEY` starts with `sk_` or `rk_` and `STRIPE_WEBHOOK_SECRET` with `whsec_`. **A live key does nothing until the variable `STRIPE_LIVE` is `"on"`**, which needs the owner's separate approval. With it on, a test key is refused as well. The admin overview names the setting that is wrong, never its value. Whether a well-formed key works at all is known only from the test-mode run below. Without `STRIPE_LIVE`, customers can still open the billing portal and signed events still arrive, so nobody is stuck in a plan.
- Production is not on sale and the server refuses its checkout. Confirm the billing portal does not offer it as a plan to switch to ([billing.md](billing.md#plans-and-what-is-on-sale)).
- Review the Studio and Production products and the active, positive, flat monthly licensed prices. Confirm each price has the intended lookup key and that its product metadata names the same tier. Record the owner-approved terms before activation.
- Check one completed test-mode subscription and a portal session. Deliver the signed webhook, verify the plan change, then replay the same event and verify one event receipt and no second plan change. Repeat with a delayed event.
- Interrupt checkout after Stripe has accepted a request. Confirm retry uses the same request and Stripe idempotency key. A different plan remains blocked until the earlier session can be reconciled. For a lost acknowledgement past expiry, compare the original session, customer and subscription in Stripe before considering a reset. Reconcile unresolved attempts before rotating credentials. An attempt created under a different credential is blocked.
- Record the approved one-time allowance, eligibility and credit conversion before funding real wallets. The 25-credit proposal is pending. Keep workspace credits separate from provider list prices and subscription prices.
- Verify that a quote ties a reservation to an admitted attempt. Check late results, a cancelled queued job, a running job with uncertain usage, duplicate settlement and an account that cannot afford another reservation. A pending outcome stays reserved until evidence resolves it. Keep paid dispatch paused until attempt and policy fences are verified.
- Use the approved 25% gross-margin rule only for published Cloudflare Workers AI model usage. Review GPU rental, storage, egress, labour, other providers and subscription prices independently. See [the pricing register](pricing-catalog.md) and [owner acceptance checks](owner-acceptance-131-132-146.md).

[Stripe webhooks](https://docs.stripe.com/webhooks) · [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests) · [Cloudflare Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
