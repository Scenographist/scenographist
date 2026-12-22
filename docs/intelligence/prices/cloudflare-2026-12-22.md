# Cloudflare prices and limits read on 2026-12-22

Price record for the private intelligence stack (SCENO-INT-18, #598), with the
platform limits asked for by #577. The repository owner supplied these figures
from a signed-in browser session on 2026-12-22. They were not checked a second
time: the session that wrote this note cannot reach Cloudflare's sites.

**This note approves nothing.** The ceiling is still 0 USD, every approval step
is still `not-approved`, and every budget line in
[resource-plan.json](../resource-plan.json) is still `unknown`. Prices change,
so read the pages again before approving `set-budget`.

Account-specific findings (usage, alerts, billing settings) are not here. This
repository is public, and they belong in the owner's private records.

## Prices (USD, before tax)

| Service | Workers Free | Workers Paid | Source |
|---|---|---|---|
| Workers | 100,000 requests a day; 10 ms CPU | $5 a month with 10M requests and 30M CPU-ms included; then $0.30 per million requests and $0.02 per million CPU-ms | [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| Cron Triggers | – | Normal request and CPU usage only | [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| D1 | 5 GB in total; 5M rows read and 100,000 rows written a day | 5 GB, 25B rows read and 50M rows written a month included; then $0.75 per GB-month, $0.001 per million read, $1 per million written | [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) |
| Queues | 10,000 operations a day; retention fixed at 24 hours | 1M operations a month included, then $0.40 per million; retention 4 days by default, configurable to 14 days | [pricing](https://developers.cloudflare.com/queues/platform/pricing/), [limits](https://developers.cloudflare.com/queues/platform/limits/) |

R2 Standard ([R2 pricing](https://developers.cloudflare.com/r2/pricing/)):

- $0.015 per GB-month, $4.50 per million Class A operations, $0.36 per million
  Class B operations, free egress.
- Free each month: 10 GB-month, 1M Class A and 10M Class B operations.
- **Announced increase:** storage goes to $0.0185 per GB-month on 2027-01-01
  for new subscriptions and on 2027-03-15 for existing pay-as-you-go ones.

Other services:

- **Email:** sends to verified recipients are free on all plans since
  2026-11-24 ([changelog](https://developers.cloudflare.com/email-service/platform/changelog/)).
- **Zero Trust Free:** 50 user seats, with token authentication included
  ([plans](https://www.cloudflare.com/plans/zero-trust-services/)). Up to 1,000
  service tokens per account
  ([limits](https://developers.cloudflare.com/cloudflare-one/account-limits/)).
  One user and two service tokens fit.
- **Tax:** depends on local policy
  ([billing policy](https://developers.cloudflare.com/billing/understand/billing-policy/)).
  The tax on the owner's invoice was not verified.

## The plan's assumed volumes against these prices

The volumes are the plan's assumptions, not measurements. A month is 30 days.

| Item | Assumed use a month | Workers Paid, on an otherwise unused account |
|---|---|---|
| Workers plan | – | $5.00 |
| Worker requests | 60,000 | Inside the allowance |
| D1 rows written | 1.5M | Inside the allowance |
| D1 storage | 1 GB | Inside the allowance |
| R2 storage | 12 GB, 10 of them free | $0.03; $0.037 at the announced price |
| Queue operations | 450,000 (write, read and delete for 5,000 messages a day, no retries) | Inside the allowance |
| Owner alert, Access | At most 60 emails; 1 user and 2 tokens | $0 |
| **Baseline** | | **About $5.03; about $5.04 at the announced R2 price** |

Not counted: Worker CPU time, D1 rows read, R2 operations, queue retries, the
dead-letter queue, any other service, and tax. On an account that already uses
its allowances, the same volumes can cost more.

**Workers Free does not fit this plan.** 15,000 queue operations a day is above
its 10,000, and the dead-letter queue needs 14 days of retention.

## Platform limits (#577)

Published limits for Workers Paid. They are not measurements of this product.

| Limit | Value | Source |
|---|---|---|
| CPU time per request | 30 s by default, configurable to 5 min | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Cron with an interval of 1 hour or more | 15 min CPU, 15 min wall time | Same |
| Subrequests per request | 10,000 | Same |
| Memory | 128 MB | Same |
| D1 databases per account | 1,000,000 at most, first 100,000 included | [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) |
| D1 database size | 10 GB | Same |

The dashboard's plan comparison still says 50,000 D1 databases. Its
**Settings > Limits** page agrees with the documentation, so do not rely on the
comparison.

Not verified: any CPU override on an individual Worker, individual D1 size
caps, and the backlog of any single queue at a given moment. #577's workload
measurements have not been run.

## Still open for #598

- **Account:** no separate account for this stack exists yet. Creating or
  choosing one is the owner's decision.
- **Billing controls, email destination and Zero Trust plan** must be confirmed
  on the chosen account. What another account has does not carry over.
- **Ceiling and approvals:** `set-budget` and every provision step.
