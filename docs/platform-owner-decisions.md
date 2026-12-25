# Platform decisions for the owner

Security, recovery and billing decisions that software work cannot settle, in one
list (25 December 2026). Everything here is off or refused until decided. Fill in the
last column, or answer on the issue. Rented GPUs, models and the infrastructure
direction stay in the register of [#439](https://github.com/Scenographist/scenographist/issues/439).

A recommendation is an engineering opinion, not an approval.

## Decide first

These block the most other work.

| # | Decision | Blocks | Recommendation | Decided |
| --- | --- | --- | --- | --- |
| P1 | Provide an isolated staging environment, and name who may write to it | Every staging check in [platform-staging-qualification.md](platform-staging-qualification.md) | Yes. Without it none of the issues below can close | |
| P2 | Release the withdrawal record (Durable Object migration `v3`, #911). **After it is deployed, no earlier version can be rolled back to** | Restoring a project safely (#548) | Yes, as a release of its own, with recording off | |
| P3 | Release to production. The last documented production build is from 8 December | Production acceptance of #129, #141, #354 | After P1 | |
| P4 | Name a person and a backup for each response role: `identity`, `media`, `platform`, `release` | #580 | At least two admins, so losing one locks nobody out | |

## Recovery and access

| # | Decision | Blocks | Recommendation | Decided |
| --- | --- | --- | --- | --- |
| P5 | How long withdrawal records are kept, and how far back a restore may reach | Turning recording on (#548, #939) | 90 days, as built. A restore can never reach further back than the records | |
| P6 | Who approves reopening after a restore, and who is second | #548 | Two people, neither of them the one who ran the restore | |
| P7 | A maintenance Worker that answers while the app is closed for a restore | #548 | Yes; without it, closing the app means errors | |
| P8 | May someone be suspended, by whom, and how is it appealed? | Account suspension; not built (#580) | Decide before building | |
| P9 | What account deletion removes, and how long records and backups outlive it | Account deletion; not built (#580) | Decide before building | |
| P10 | Which other admin actions are allowed: retry a job, pause a queue, revoke one token or review link | #130 | Revoking first; it cannot spend money | |
| P11 | Shared project roles, and what each may see | Editor and reviewer cases of #545 | | |

Decided on 24 December 2026: a password reset, or losing admin access, ends every
session and connector token of that account.

## Files

| # | Decision | Blocks | Recommendation | Decided |
| --- | --- | --- | --- | --- |
| P12 | A private malware scanner. Hosted scanning services are ruled out in #439 | Turning scanning on (#363) | Keep scanning off until one runs | |
| P13 | How long a refused or unchecked copy is kept (`QUARANTINE_RETENTION_DAYS`, #791) | The same | Unset keeps them, and they count towards the owner's storage | |
| P14 | How much storage each account gets | The storage limit | | |
| P15 | Who may release a file for use, for which purposes, and how long that record is kept | #546, #363 | | |

## Billing

| # | Decision | Blocks | Recommendation | Decided |
| --- | --- | --- | --- | --- |
| P16 | Is image generation offered at all, and at what price? The direction in #439 allows no hosted model, and today's image model is hosted | #838, #361 | Keep it off until a first-party model exists | |
| P17 | The most one account, and all accounts together, may spend, and over how many days | Any paid generation (#547, #979) | Required before P16 can take effect | |
| P18 | How balances are funded, and whether new accounts get an allowance | #360 | | |
| P19 | Who may settle credits left reserved by an unknown outcome, and is a second person needed? | #547 | One admin with written evidence, never for their own account | |
| P20 | Prices for Studio objects and worlds. They use hosted services too, so P16's question applies | #360 | Keep them off | |
| P21 | Plan prices and what each plan includes, then Stripe **test-mode** prices and webhook | #132, #361 | Test mode first; live is a separate decision | |
| P22 | A measured staging run, and the dated tariff to cost it with | #577 | After P1 | |

## Connections and email

| # | Decision | Blocks | Recommendation | Decided |
| --- | --- | --- | --- | --- |
| P23 | The domain and address that send recovery email | #844 | A subdomain used only for account email | |
| P24 | A Google Cloud project for the Drive picker, separate from sign-in, and where its tokens are stored | #146 | A separate project, so the sign-in screen does not change | |
| P25 | The account and session for a recorded Claude Code check of the connector | #142 | A synthetic project with one scene | |
| P26 | The wording for connectors that only export files | #141 | "Files only · not live sync", as built | |
| P27 | Access to `Scenographist/model`, to agree the connector contract with it | Shared contract tests | Read access first. Its counterpart here is `docs/contracts/connect.v1.fixture.json` | |
