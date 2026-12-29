# Owner packet: what only you can do next

28 December 2026. Six jobs that software work cannot finish, in the order that unblocks the most.
Every feature here is built and tested locally with synthetic data, and is **switched off**.
Nothing on this page has been run on staging or production. Nothing here is an approval.

The full list of decisions, with recommendations, is [platform-owner-decisions.md](platform-owner-decisions.md);
its numbers (P1 to P29) are used below. Write each answer there or on the issue.

| # | Job | Your part | Closes or unblocks |
| --- | --- | --- | --- |
| 1 | [Response roles](#1-response-roles) | 8 names | #580 |
| 2 | [Retention and budgets](#2-retention-and-budgets) | 6 numbers | #548, #363, #360, #547 |
| 3 | [Staging restore](#3-staging-restore) | A staging copy, and 3 people | #131, #548 |
| 4 | [Stripe in test mode](#4-stripe-in-test-mode) | A Stripe test account | #132, #360 |
| 5 | [Recovery email](#5-recovery-email) | A sending domain | #844 |
| 6 | [File scanning](#6-file-scanning) | A scanner you approve | #363 |

**One thing has a date.** World files that still sit with World Labs stop loading on **28 February 2027**. Copying them into
our storage is built and needs three things from you: a deployment, a check of the account's terms, and an amount of
storage (`WORLD_COPY_MAX_BYTES`). Steps: [world-copies.md](world-copies.md). The dry run there shows how many there are.

## 1. Response roles

Fill in the table in [incident-response.md](incident-response.md#who-responds): a person and a backup for
`identity`, `media`, `platform` and `release`. Then three more answers:

- How quickly each must respond, and who is called if they do not.
- How long the admin audit trail is kept. Today it never expires.
- At least two people with admin access, so that losing one locks nobody out.

**Already decided (24 December):** losing admin access, or a password reset, ends every session and every
connected app of that account. It is in the code. Three things stay different:

| | What it does | Built |
| --- | --- | --- |
| End access | Signs the person out everywhere and disconnects their apps. They can sign in again | Yes |
| Remove admin rights | The above, and no more admin access. The ordinary account stays | Yes |
| Suspend or delete an account | Nobody can sign in to it | **No.** Decide P8 and P9 first |

Still open: should ending access also stop the person's **review links** and their **paid work already
waiting**? Today neither stops. And a request already running at that moment can still finish once, such as
saving a scene or starting paid work. Admin changes, new review links and new app connections cannot
([#1574](https://github.com/Scenographist/scenographist/pull/1574)). Should the others be closed too, paid work first?

**Proof to keep:** the names, the date, and one exercise in which the backup does the work.

## 2. Retention and budgets

| Number | Proposed | If you leave it open |
| --- | --- | --- |
| Days a deletion record is kept, and so the oldest backup you can restore (P5) | 90, **not approved** | Recording stays off, and a restore cannot be shown to be safe |
| Days a refused or unchecked upload is kept (`QUARANTINE_RETENTION_DAYS`, P13) | none | Kept for ever, and counted towards that person's storage |
| Storage for each account (P14) | none | No limit |
| Most one account may spend, and over how many days (P17) | none | All paid work is refused |
| Most all accounts together may spend, and over how many days (P17) | none | All paid work is refused |
| How old a backup may be, which is how much work a restore may lose | none | Nobody can say whether a restore was good enough |

The 90 days are one constant in the code, so another number is a small change before the release.

**Decided (27 December):** the owner accepts that Studio cannot start an object or a world until a price for it and both
spending limits are approved. [#943](https://github.com/Scenographist/scenographist/pull/943) does this and is on `main` since
28 December, so **the next deployment brings the stop**. Until then those starts are not checked against any credits.
No price or limit is approved by this.

**Before the credit ledger is applied** (migration 0073, [#1465](https://github.com/Scenographist/scenographist/pull/1465)): the
migration register gives one query that must return no rows. A row means that an account was charged more than it holds,
and the migration would stop without changing anything.

### Four choices about accounts

They belong to pull requests that are not merged. The column "Now" is what the code does if you say nothing.

| Question | Now | Recommendation |
| --- | --- | --- |
| Paid credits left when a person deletes their account | Lost. The server gives the amount, so the page can warn first; that page is not built | Ask a lawyer whether bought credits must be refunded |
| Paid work that fails, and that we pay for | Counts towards the person's spending limit; no credits are charged | Keep it, so that repeated failures cannot run up a bill |
| Someone else typing wrong passwords for an address | Makes that person wait before they can sign in too. A password reset ends the wait | Let a browser the person has used before skip the wait. Not built |
| Downloading all of an account's data | Any signed-in session can, and it is not recorded | Ask for the password, record it, and limit it to one a day. Not built |

### Three ways to price generation

No price is chosen here, and image generation stays off (P16). All three use the same ledger, confirmation
and refund rules, so the choice does not need new safety work.

| | How it works | What it needs from you | State |
| --- | --- | --- | --- |
| A. One price for each action | The button shows the price; that exact price is reserved, then charged or given back | A price for each action, provider and quality | Built, unapproved |
| B. Measured use, up to a maximum | The maximum is reserved; what was really used is charged | A dated tariff for each provider, and a maximum | Built as an interface ([#1507](https://github.com/Scenographist/scenographist/pull/1507)), no tariff |
| C. Included in the plan, then A | A monthly amount of credits comes with a plan | Plan prices, monthly credits and how long they last | Built ([#1467](https://github.com/Scenographist/scenographist/pull/1467), [#1500](https://github.com/Scenographist/scenographist/pull/1500)), empty |

**Recommendation:** A first. It is the only one where the person sees the exact price before pressing.
Two gaps to price as well: the text model that improves an image request, and typed scene commands.

## 3. Staging restore

**First:** approve P1 (a staging copy), P2 (the one-way release, in
[stages](withdrawal-record-rollout.md)), P6 (three different people) and P7 (the maintenance Worker).

1. Turn recording on in staging and wait for one hourly run. A backup from before that cannot be used.
2. Follow [staging-restore-handoff.md](staging-restore-handoff.md), steps 0 to 4. Its first command changes nothing:

   ```bash
   npm run preflight -- --target preview --config <owner source config> --intent deployment/staging-source.local.json --online --json
   ```

3. Write down the time of the last good save before the backup, of closing, and of reopening. The first gap is
   the work lost; the second is the recovery time.
4. Stop if any check does not say what the page expects. Start again from the backup in a **new, empty** copy.

**Not ready:** the program that undoes old access and deleted files after a restore runs only locally. Its
connection to staging can be written once the staging copy exists.

**What it did locally:** ten accounts, 50 scenes and 30 files were ready to open after 1.2 seconds. The 20 edits
and 10 files made after the backup were lost, as expected, and nothing that had been deleted came back. A copy
through separate processes took 38.6 seconds for one scene and ten files. **Neither predicts a real restore.**

## 4. Stripe in test mode

1. Create a Stripe **test** account with one product for each plan. The price's lookup key is the plan name.
2. Use a restricted test key (`rk_test_`). It may write Checkout Sessions, Billing Portal and Subscriptions, and
   read Prices, Products, Events and **Invoices**. Without Invoices, monthly credits and refunds wait.
3. Set both secrets in staging, at the prompt. Never paste them in a chat, an issue or a file:

   ```bash
   npx wrangler secret put STRIPE_SECRET_KEY --env preview
   ```

   ```bash
   npx wrangler secret put STRIPE_WEBHOOK_SECRET --env preview
   ```

4. Do [the billing check for #132](owner-acceptance-131-132-146.md#132-test-mode-billing-replay). Once
   [#1467](https://github.com/Scenographist/scenographist/pull/1467) and the pull requests on top of it are in, do the longer list
   in `docs/billing-live-configuration-checklist.md`, which comes with them.
5. Send one event twice. The second answer must be `"duplicate": true`, with nothing changed:

   ```bash
   stripe events resend <event id>
   ```

**Stop** if a key begins with `sk_live_` or `rk_live_`, or an event says `"livemode": true`.
**Proof to keep:** Stripe ids, times, and the plan and credits before and after. No customer details.

## 5. Recovery email

1. Choose the domain and address (P23). A subdomain used only for account email is safest.
2. Onboard it in Cloudflare Email Sending, and let it send **only to one test mailbox**. The configuration is in
   [password-recovery.md](password-recovery.md#checking-real-delivery).
3. Set `AUTH_EMAIL_FROM` and `PUBLIC_ORIGIN` in staging and do the checks listed there: one use only, 30 minutes,
   the same answer for an unknown address, and other devices signed out.
4. Production is a separate decision. Until then the page says that recovery is not available.

Known, and not part of recovery: the sign-up form still says when an address already has an account.

## 6. File scanning

1. Approve a scanner that runs privately (P12). Hosted scanning services are ruled out in
   [#439](https://github.com/Scenographist/scenographist/issues/439). It must answer as described in
   [file-intake.md](file-intake.md#scanning-before-a-file-is-available).
2. Decide the days in job 2 **before** turning it on.
3. In staging, set `FILE_SCANNER` and `FILE_SCANNER_ID`, then `FILE_SCANNING`. Try five files:

   | File | Expect |
   | --- | --- |
   | A clean PNG | Added |
   | The [EICAR test file](https://www.eicar.org/download-anti-malware-testfile/) with a PDF header | 422, never listed |
   | A PNG named and sent as a PDF | Refused |
   | Any clean file, with the scanner stopped | 503, nothing added |
   | A clean 25 MB file | Added, and memory stays below the Worker's 128 MB |

4. To stop, unset `FILE_SCANNING`. Files already added stay.

**Know before you decide:** files stored earlier are not checked by themselves, three outages lock a file until the
scanner's name changes, and 100 MB splat scans are refused while scanning is on.
