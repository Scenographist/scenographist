# Capability inventory (#132)

`GET /api/capabilities` (no sign-in) says what this deployment can do. Each
capability has one state, a stable reason code, a timestamp where one is known,
and a fixed message that is safe to show anyone. The model is in
`worker/services/capabilities.ts`. The contract is `scenographist.capabilities/v1`,
and its fixture is `docs/contracts/capabilities.v1.json`: three synthetic
environments, checked by `worker/test/capabilities.test.ts`.

```json
{
  "contract": "scenographist.capabilities/v1",
  "environment": "production",
  "checkedAt": "2026-12-09T12:00:00.000Z",
  "capabilities": [
    { "id": "billing.checkout", "area": "billing", "label": "Payment",
      "state": "unconfigured", "reason": "setting_missing",
      "message": "Payment is not set up here yet.", "since": null }
  ]
}
```

## States and reasons

States are evaluated in this order; the first that applies wins.

| State | Reasons | Meaning | `since` |
| --- | --- | --- | --- |
| `disabled` | `terms_blocked`, `terms_unconfirmed`, `not_offered`, `price_missing` | Off on purpose, the same in every environment. Each is a refusal a route already enforces. | Date the provider register row was checked, else null |
| `unconfigured` | `setting_missing`, `binding_missing` | A setting (secret or variable) or a binding this environment needs is absent. | null |
| `disabled` | `runtime_not_permitted`, `model_retired`, `model_not_allowed` | The binding is present, but the runtime policy forbids hosted inference (the #372 draft of 2026-12-12; the local adapter refuses every hosted host), or the model it would be asked for is retired at the catalog or is not on the assistance model list (`assistanceModels.ts`, [assistance-models.md](assistance-models.md)). Checked after the binding, so an absent binding still reads `binding_missing`. The message names the manual path: "You can still write it by hand." | null |
| `disabled` | `no_machine` | It runs only on a machine Scenographist operates, and none is ready. Checked after the first-party policy and before the other reasons. Expected until machines are approved, so it never degrades the admin section. | null |
| `unavailable` | `provider_failing` | Allowed and configured, but the provider's last 3 finished jobs in the last 30 minutes all failed. Informational: requests are not refused because of it. | Finish time of the first of those failures |
| `disabled` | `paused` | An operator paused it ([super-admin.md](super-admin.md#pause-switches-and-read-only-mode-1329)). It replaces only `available` and `provider_failing`; a pause for one plan or account shows only to them. | When it was paused |
| `available` | `ok` | | null |

## Sources

Nothing is configured twice. Each state comes from a check that already exists:

- `disabled`: the assistance model list (`assistanceModels.ts`), the provider register (`providers.ts`), the price table (`pricing.ts`; image to layout and split into parts need an approved row, and split has none yet) and the video routes, which are not offered yet.
- `unconfigured`: the adapter registry's required settings (`adapters.ts`), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, the Google and X sign-in settings, the password recovery sender ([password-recovery.md](password-recovery.md)), and the `AI` binding.
- `unavailable`: `generation_jobs` rows. Only provider, status and finish time are read.

Generation capabilities are listed per registered adapter (`generation.<kind>.<provider>`), so a new adapter appears without a change here.

### Command rail, stills and our own machines (#1143)

| Id | Read by | Today |
| --- | --- | --- |
| `analysis.commands` | The command rail, which says so before anyone types | Model retired and hosted models refused |
| `render.still` | **Render still** in Takes | `no_machine`; with a machine, `not_offered` until a render route exists (#1112, #391) |
| `render.sequence`, `inference.first-party` | Nothing yet | As `render.still` |
| `render.machine` | Nothing yet | Whether any machine is ready: active, in an open pool, seen in the last 45 seconds, with a valid credential and release, and not failing. Only yes or no is shown. Machines can enrol only in the test environment, so elsewhere it is always no |

## Route refusals

Google and X sign-in are opened as pages, so they never answer with JSON. Whatever
goes wrong returns to `/login?error=<code>`, with a code from the fixed list in
`shared/sign-in-errors.ts`. The form leaves out a button whose capability is
`unconfigured` or `disabled`.

The existing 503s for these capabilities keep their status and message, and now
add `details: { capability, reason }` with the same ids and reason codes, e.g.
`{"error":"Billing is not configured","details":{"capability":"billing.checkout","reason":"setting_missing"}}`.
A route reports the check it actually hit; `capability` is null where the route
cannot name one provider (image layout with no host at all). Covered: Stripe
prices, products, checkout, portal and webhook; password recovery; video,
animate and video iteration; prompt generation; every job refused by the
provider register or a missing adapter setting; image layout; split into parts;
brief breakdown create and retry without the AI binding (`analysis.breakdown`,
`binding_missing`), refused before a run is stored or quoted; and, with the
binding present, create and retry whose model is retired or not allowed
(`runtime_not_permitted`, `model_retired`, `model_not_allowed`), refused at the
same point and again before the binding is called. Each of these refusals ends
with the manual next step and stores, quotes and charges nothing.

## What a response never carries

- **Public view:** no setting value, no setting or binding name, no provider id, and no user, prompt or error text.
- **Admin view** (`evaluateCapabilities`, `CapabilityDetail`): adds `provider`, `requires` and `missing` as names only, never values.

## Configured is not verified (admin view)

`available` means a capability is allowed and its settings are present. It does not mean the provider has ever answered this deployment. The admin section adds billing evidence from the signed-event ledger (#199, `stripe_events`, kept 30 days):

- `verifiedAt` on `billing.webhook` is when the newest signed Stripe event was verified and acted on here. A replayed event (same id) is answered `duplicate` and recorded once, so it does not move this time (`capabilities.test.ts`, "dates the webhook…").
- `verifiedAt` on `billing.checkout` is when the newest signed `checkout.session.completed` was received here. It is dated even when the event changed no user, for example one sent by `stripe trigger` without this app's `userId`. So it proves a signed delivery, never a plan change. The plan change is proved only by reading back the test user's plan after a checkout started from this app ([owner-acceptance-131-132-146.md](owner-acceptance-131-132-146.md#132-test-mode-billing-replay)). The same holds for `billing.webhook`: an event type with no handler moves its time but changes nothing (`capabilities.test.ts`, "an ignored event…").
- `null`: none on record in the window. `unverified` lists these ids. The section is not degraded for it, because a quiet store is not a fault, but the operator must not read `available` as working.
- Absent: not tracked. That covers every non-billing row, and billing when the ledger could not be read (`billingEvidenceRead: false`).

Event ids, customers and amounts are never returned. Checking the live Stripe account itself remains an owner step.

## Not wired yet

- **Admin panel: wired.** The operations overview has a `capabilities` section, "Environment readiness" in the console (`adminCapabilitySection`; `docs/super-admin.md`). It is the admin view, with setting names but never values. `disabled` never degrades the section, while `unconfigured` and `unavailable` do. If provider runs cannot be read, the section still reports settings states and says that provider failures are not shown. Acceptance against a real account's settings (for example live Stripe keys) is still open.
- **Client.** The billing messages from #183/#199 still read the Stripe routes directly. Moving them to this endpoint is a later, separate change.
- **The command rail only informs.** Send still asks the server, which refuses for itself.
- **Unchanged behaviour.** Cost preview, refusals and retries are unchanged: no route reads the inventory.
