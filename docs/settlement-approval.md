# Who may settle held credits (#547)

**Status: an owner decision is needed before paid requests are turned on.** Today one
admin can settle. No account has funded credits and no price is approved, so there is
nothing to settle yet.

## What is already enforced

- An admin cannot settle their own credits.
- The admin must state what the provider's records show, and where they looked.
- The settlement and its audit row are saved together or not at all.
- A settlement cannot be changed, and only one can win.
- The most one settlement can move is the fixed price of one image or Studio job.

What it does not prevent: one admin settling for a friend, or a careless reading of the
provider's records. The audit trail shows both afterwards.

## The choice

| | A. One person | B. Two people | C. Two people above an amount |
| --- | --- | --- | --- |
| How it works | As built | One admin proposes, another confirms | One up to a daily limit per admin, two above it |
| Prevents a single admin's mistake or favour | No, only records it | Yes | Limits it |
| Needs | Nothing more | At least two active admins, a new table and screen steps | The same, plus an approved limit |
| If the second admin is away | – | The credits stay held, and count towards the spend limit | Small ones still move |

**Recommendation: A while images are the only paid work and each costs one fixed price,
with a monthly look at the `admin.settle-credits` audit rows by someone who did not make
them.** Move to B before metered or larger charges can be held, or once there is
money to refund rather than credits to return.

## Design for B, not built

- **Proposal:** a row with the reservation, outcome, evidence, proposer and time. One open
  proposal per reservation. It changes no balance.
- **Confirmation:** by an active admin who is neither the proposer nor the account's
  owner. They choose the outcome themselves, without seeing the proposer's until they
  answer. If the two differ, nothing is settled and both answers are kept.
- **One transaction:** the check that both people are still active admins, the settlement
  and both audit rows. The existing "not yet settled" condition stays in that statement, so a
  request that finishes late still cannot be charged twice.
- **Expiry:** a proposal lapses after 7 days. The credits stay held.
- **One active admin only:** settling stops. It never falls back to one person by itself.
- **Turning it on:** the owner's setting, read by the server. An unknown value means B.

## Should every admin be able to settle?

Admin access is one role today. A separate "may settle" permission would be a column on
the grant, given and removed with a reason like the grant itself. It is worth adding when
someone needs the console but should not touch money.
