# Owner acceptance: #131, #132, #146

Three owner-run checks, one per issue. Each lists:
- the prerequisites, which already exist on `main`;
- the sample check;
- the expected result;
- the evidence to keep.

Local proof is linked rather than repeated. Nothing on this page was run
against a remote account. None of these checks deploys, changes credentials or
makes a paid call. They all run in a non-production environment the owner
approves.

## Acceptance map

| Issue: criterion | Local evidence | Still needs |
| --- | --- | --- |
| #131: each drill has a dated record with commands and result | `evidence/recovery-drills/2026-12-09-s03-local-drills.json`, `2026-12-10-s01-*` | One staging record per drill ([handoff §6](staging-restore-handoff.md#6-evidence-per-required-drill)) |
| #131: a duplicate delivery starts no second provider task | `worker/test/duplicate-delivery.test.ts`, `provider-enqueue.test.ts` (landed) | `<date>-staging-duplicate-delivery.json` with the provider mocked |
| #131: the restore reopens a known scene with its assets | `2026-12-10-s01-rehearsal-*.json`, handoff dry run (#302) | `<date>-staging-restore.json` (handoff §1–4) |
| #132: unconfigured, no checkout request is sent | `tests/e2e/billing-unavailable.spec.ts` (pointer and keyboard, #266), `billing-atomic.test.ts` (landed) | Nothing |
| #132: a signed test-mode update changes the plan; a replay changes nothing | `worker/test/billing.test.ts` (#266, synthetic HMAC) | The test-mode run below: real test prices, `sk_test_` key and webhook secret on `preview` |
| #146: the unselected document is not readable | `not_selected` before any Drive call: `drive-import.test.ts`, `drive-draft-integration.test.ts` (landed) | The live Picker run below (Google answers 404) |
| #146: sign-in asks only `openid email profile` | `worker/test/google-signin-scope.test.ts` (landed) | A screenshot of the consent screen in the live run |

Interrupted-attach recovery and its tests landed in #308 (with #277 and S03's #305 draft discard). They are not an acceptance criterion; they make the live run's re-pick step pass.

## #131: staging restore and the four drills

**Prerequisites:**
- [staging-restore-handoff.md §0](staging-restore-handoff.md#0-prerequisites): an approved staging source, an empty restore destination and a reviewed intent for each;
- a read-scoped token;
- providers disabled or mocked.

**Sample check:** follow handoff steps 1–4 once with one known scene of three assets, one of them shared by two objects.

| Step | Expect |
| --- | --- |
| §1, `npm run preflight -- --target preview --config … --intent … --online --json` for each side | No `CF_*`, `RESOURCE_MISSING` or `LIVE_BINDING` findings. The five restore bindings all differ from the source's. |
| §3, `restore-preflight-cli.ts` on the empty destination | Exit 0 |
| The same command once the restore is done | Exit 3, `repeated_run` and `target_not_empty` |
| §4, reopen | Revision, title, each object's asset and every asset's SHA-256 match. Status `complete`. |

Each dated record in [§6](staging-restore-handoff.md#6-evidence-per-required-drill) follows the shape of the local proof:
- the rehearsal records listed in [recovery-drills.md](recovery-drills.md#restore-rehearsal-with-a-damaged-source-s01-910-december-2026);
- the handoff's local dry run in [§7](staging-restore-handoff.md#7-local-dry-run-of-this-handoff-10-december-2026).

**Still owner-only:**
- provisioning;
- every step marked **writes**;
- deploying the restore Worker;
- certifying recovery.

## #132: test-mode billing replay

**Prerequisites:**
- A non-production environment with migration `0018_stripe_event_ledger.sql` applied ([billing.md](billing.md#webhook-replay-and-ordering-132)).
- Stripe **test-mode** prices carrying the lookup keys `concept`, `studio` and `production` (`worker/services/stripe.ts`).
- The test-mode `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` set on that environment only.
- A throwaway test user with a test-mode subscription.

**Before the first write**, name the environment and prove it is test mode:

- **Name the target.** It is `--env preview` (Worker `scenographist-preview`, `wrangler.toml` `[env.preview]`). Its `ENVIRONMENT` var reads `production` by design, so it does not identify the environment; check the Worker name and origin instead.
- **Run the read-only preflight:**

  ```bash
  npm run preflight -- --target preview --intent deployment/preview.local.json --online --json
  ```

  It must show no `CF_*`, `RESOURCE_MISSING` or `LIVE_BINDING` finding, and an origin that is not the production origin.
- **Prove the key is a test key.** The secret key must begin `sk_test_`, and the webhook endpoint must be created in Stripe's **test mode**, pointing at the preview origin's `/api/stripe/webhook`. The route does not check `livemode` (`worker/routes/billing.ts`), so this check is the only guard. Every event must read `"livemode": false`.
- **First write:** `npx wrangler secret put STRIPE_SECRET_KEY --env preview` (and `STRIPE_WEBHOOK_SECRET`), entered at the prompt. Never use `--env production`.

**Sample check** ([billing.md, Owner steps](billing.md#owner-steps-not-done-by-this-change)):

| Action | Expected result |
| --- | --- |
| Admin `GET /api/admin/overview`, `capabilities` section, before any event | `billing.webhook` reads `available`, with `verifiedAt: null` and listed in `unverified`. Configured is not verified ([capabilities.md](capabilities.md#configured-is-not-verified-admin-view)). |
| In the test-mode dashboard, change the throwaway user's subscription to another plan, which sends `customer.subscription.updated` for that customer. (`stripe trigger` makes a new customer and would not touch this user.) | The webhook answers `{ "received": true }`. The user's stored plan changes once. `billing.webhook.verifiedAt` is set to that processing time. |
| Resend the **same** event (dashboard "Resend", or `stripe events resend <evt_id>`) | The webhook answers `{ "received": true, "duplicate": true }`. The plan and its timestamp are unchanged, and `verifiedAt` does not move. |
| Complete one test-mode checkout, started from the app's own upgrade button as the throwaway user | `billing.checkout.verifiedAt` is set, and that user's `GET /api/auth/user` `subscriptionTier` changes once the `customer.subscription.created` that follows is received. A `stripe trigger checkout.session.completed` also sets `verifiedAt` but changes no user, so it does not count. |

**Evidence:** write `docs/evidence/billing/<date>-test-mode-replay.json` with:

- the date and environment (`preview`);
- `livemode: false`;
- for each delivery: the event type, the HTTP status and `duplicate`;
- the plan before and after, read from `GET /api/auth/user` `subscriptionTier`;
- the `billing.webhook` and `billing.checkout` `verifiedAt` readbacks.

Leave out event ids, customer ids, emails, amounts and keys. The replay result
is the second delivery's `duplicate: true`, an identical account read, and an
unchanged `verifiedAt`. The local equivalent is `worker/test/billing.test.ts`,
"a signed test-mode update reaches the customer's next account read; its replay
leaves that read identical" (merged with #266).

**Local proof:**
- `worker/test/billing-atomic.test.ts`, which uses synthetic HMAC-signed events with `livemode: false`;
- `tests/e2e/billing-unavailable.spec.ts`.

**Not to do:** live keys, a real payment, or a production environment.

## #146: the minimum live Drive Picker evidence

**Prerequisites:** [drive-import.md, Owner prerequisites](drive-import.md#owner-prerequisites-exact-list), items 1 and 2:
- a Google Cloud project with the Picker and Drive APIs enabled;
- an OAuth client that adds only `drive.file`;
- an origin-restricted Picker API key and the app id;
- the owner's decision on where Drive tokens are stored.

The route, the token exchange and the Picker launch are not built yet
([Outstanding](drive-import.md#outstanding-owner-gated)). This check therefore
follows that work, and `DRIVE_IMPORT_ENABLED` stays `false` until it passes.

**Sample check (prerequisite 4), in a test Google account:**

| Action | Expected result |
| --- | --- |
| Put two documents in one folder. Pick only one in the Picker. | The picked file imports: an `applied` receipt and a project file. |
| Using the same `drive.file` token, request the other file | 404 from Google. No receipt; never stored. |
| Pick a PNG or JPEG in the brief form and let it attach | `applied`; the brief draft lists it `ready` |
| Pick the same image again | `unchanged`. No download and no new file. The stored reference comes back, and attaching it is `already`: one reference, with the draft version unchanged (#308). |
| Sign-in scopes on the consent screen | `openid email profile` for sign-in; `drive.file` only for the Drive grant |

**Evidence:**
- the date;
- the HTTP statuses;
- the receipt statuses;
- a screenshot of the consent screen's scope list.

Do not keep Drive file ids, tokens or file names from a real account.

**Local proof:** `worker/test/drive-draft-integration.test.ts`, which uses fake Picker and Drive with synthetic bytes, real Files storage and the real draft route.

**Decided (10 December 2026):** when a Drive file changes, keep both references
(append), as today ([drive-import.md](drive-import.md)). Drive token storage stays
open until the Google project exists.
