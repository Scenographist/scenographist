# Deleting an account (#1116, #1117)

**Status: built, off, not deployed.** It needs one decision: how many days a person has to change
their mind. Set `accountPolicy.deletionGraceDays` in `shared/account-policy.ts` to 1 to 90. Until then
every request is refused and nothing changes.

## What a person sees

1. **They ask.** They type "delete my account" and their password. An account without a password needs a
   sign-in from the last ten minutes.
2. **Access ends at once.** Sessions, API tokens and connected apps end. Review and package links stop. Open scenes
   close. Queued and running work stops. Stripe is told not to renew.
3. **They can change their mind.** Until the date they were given they can sign in, and the only thing they
   can do is cancel. Projects, links and the renewal come back. Tokens and connected apps do not: they have
   to be made again.
4. **After that date** the hourly job deletes the account. Until that work begins, cancelling still works.

Paid credits that were not used are lost with the account, and nothing is refunded. `unusedCredits` has the
amount in microcredits, so the page can say so before the person confirms.

## What is deleted

- Any open subscription, first. If Stripe does not answer, nothing is deleted and the next run tries again.
- Every project, through the same final deletion as Recently deleted.
- Every file under the account's own folders, including packages, models, worlds and published takes, and private copies of uploads that wait for a safety check or were refused by one.
- The account, and with it every other table that belongs to it.

A run that stops is taken up by the next one. A large account takes several runs.

While an account waits, no job of it can start, and each hourly run stops what is left. A subscription that
starts meanwhile, from a checkout page that was still open, is told not to renew as well.

**A deletion that is stuck** begins nothing: Stripe does not answer, or the account got an admin role while it
waited. `GET /api/admin/account-deletions` lists every waiting account, with `stuck` one day after its date.

## What is kept

- The credit ledger, reservations, disputes and usage readings: amounts, dates, job ids and Stripe event
  ids, under the account's id. The id is random and names nobody once the account is gone. A reason an
  operator typed for a credit adjustment stays too.
- The admin record. An account named in it cannot be deleted here. Each request, cancellation and finished
  deletion adds a line to the admin audit with the account's id.
- A row in `account_deletions` with the id and the dates.
- With the withdrawal record on, an `account` entry, for 90 days.

**Not touched:** the customer and invoices at Stripe, backups until they expire, and logs until Cloudflare
drops them. Uploads held in quarantine are filed by content, not by account, so they are not found by this.

## API

| Route | Answer |
| --- | --- |
| `GET /api/account/deletion` | `available`, `reason` (`not_configured`, `admin_record`), `graceDays`, `confirmWith` (`password`, `recent-sign-in`), `unusedCredits`, `pending` (`requestedAt`, `deleteAfter`, `cancellable`) |
| `POST /api/account/deletion` `{ confirm: "delete my account", password? }` | 202 with `requestedAt` and `deleteAfter`. The session has ended. Refusals in `details.reason`: `setting_missing`, `admin_record`, `password_required`, `password_wrong`, `sign_in_again` |
| `POST /api/account/deletion/cancel` | `subscription`: `renews`, `unchanged`, or `ends` when Stripe could not be told. 410 `too_late` once deletion began |

While an account waits, `GET /api/auth/user` has `deleteAfter`, and every other route answers 403 with
`details.reason: "account_deleting"`.

## Decisions still open

- The number of days.
- Unused paid credits: lost, as built, or refunded.
- How long accounting records are kept, and whether the law asks for more or less than this.
- What happens to published takes, review links and package links of a deleted account. Here they go.
- An email when a deletion is asked for and when it is done. No sender is set up (#844).

## If a backup is restored

A backup from before the deletion brings the account back. Its `account` entry in the
[withdrawal record](withdrawal-record.md) stops the restore plan for each of its projects, as a deleted project does.
Nothing removes the account's own row yet; a person has to.
