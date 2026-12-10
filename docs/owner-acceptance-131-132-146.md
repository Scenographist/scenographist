# Owner acceptance: #131, #132, #146

Three owner-run checks, one per issue. Each lists:
- the prerequisites, which already exist on `main` or in an open PR;
- the sample check;
- the expected result;
- the evidence to keep.

Local proof is linked rather than repeated. Nothing on this page was run
against a remote account. None of these checks deploys, changes credentials or
makes a paid call. They all run in a non-production environment the owner
approves.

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

**Sample check** ([billing.md, Owner steps](billing.md#owner-steps-not-done-by-this-change)):

| Action | Expected result |
| --- | --- |
| Admin `GET /api/admin/overview`, `capabilities` section, before any event | `billing.webhook` reads `available`, with `verifiedAt: null` and listed in `unverified`. Configured is not verified ([capabilities.md](capabilities.md#configured-is-not-verified-admin-view)). |
| In the test-mode dashboard, change the throwaway user's subscription to another plan, which sends `customer.subscription.updated` for that customer. (`stripe trigger` makes a new customer and would not touch this user.) | The webhook answers `{ "received": true }`. The user's stored plan changes once. `billing.webhook.verifiedAt` is set to that processing time. |
| Resend the **same** event (dashboard "Resend", or `stripe events resend <evt_id>`) | The webhook answers `{ "received": true, "duplicate": true }`. The plan and its timestamp are unchanged, and `verifiedAt` does not move. |
| Complete one test-mode checkout | `billing.checkout.verifiedAt` is set. This is the only end-to-end proof that the secret key works. |

**Evidence:** keep the date, the environment name, the HTTP status and the
`duplicate` value for each delivery, and the two `verifiedAt` readbacks. Leave
out event ids, customers and amounts.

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
| Pick the same file again | `unchanged`. No download and no new file. The stored reference comes back, and attaching it is `already` (#308). |
| Sign-in scopes on the consent screen | `openid email profile` for sign-in; `drive.file` only for the Drive grant |

**Evidence:**
- the date;
- the HTTP statuses;
- the receipt statuses;
- a screenshot of the consent screen's scope list.

Do not keep Drive file ids, tokens or file names from a real account.

**Local proof:** `worker/test/drive-draft-integration.test.ts`, which uses fake Picker and Drive with synthetic bytes, real Files storage and the real draft route.

**Still the owner's decision:** replace versus append when a Drive file
changes ([drive-import.md](drive-import.md)). Today the reference is appended.
