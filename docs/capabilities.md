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
| `disabled` | `provider_ended`, `terms_blocked`, `terms_unconfirmed`, `not_offered`, `price_missing`, `ceiling_missing` | Off on purpose, the same in every environment. Each is a refusal a route already enforces. | Date the provider register row was checked, else null. For `provider_ended`, the day it ended |
| `unconfigured` | `setting_missing`, `binding_missing` | A setting (secret or variable) or a binding this environment needs is absent. | null |
| `disabled` | `price_missing`, `runtime_not_permitted`, `model_retired`, `model_not_allowed` | `price_missing`: the key is set, but objects and worlds in Studio have no approved price. The others: the binding is present, but the runtime policy forbids hosted inference (the #372 draft of 2026-12-12; the local adapter refuses every hosted host), or the model it would be asked for is retired at the catalog or is not on the assistance model list (`assistanceModels.ts`, [assistance-models.md](assistance-models.md)). Checked after the binding, so an absent binding still reads `binding_missing`. The message names the manual path: "You can still write it by hand." | null |
| `disabled` | `no_machine` | It runs only on a machine Scenographist operates, and none is ready. Checked after the first-party policy and before the other reasons. Expected until machines are approved, so it never degrades the admin section. | null |
| `unavailable` | `provider_failing` | Allowed and configured, but the provider's last 3 finished jobs in the last 30 minutes all failed. Informational: requests are not refused because of it. | Finish time of the first of those failures |
| `disabled` | `paused` | An operator paused it ([super-admin.md](super-admin.md#pause-switches-and-read-only-mode-1329)). It replaces only `available` and `provider_failing`; a pause for one plan or account shows only to them. | When it was paused |
| `available` | `ok` | | null |

## Sources

Nothing is configured twice. Each state comes from a check that already exists:

- `disabled`: the assistance model list (`assistanceModels.ts`), the provider register (`providers.ts`), the price table (`pricing.ts`; images from a message, 3D from a prompt, image to layout and split into parts need an approved row, and none of them has one yet) and the video routes, which are not offered yet.
- `unconfigured`: the adapter registry's required settings (`adapters.ts`), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, the Google and X sign-in settings, the password recovery sender ([password-recovery.md](password-recovery.md)), and the `AI` binding.
- `unavailable`: `generation_jobs` rows. Only provider, status and finish time are read.

Generation capabilities are listed per registered adapter (`generation.<kind>.<provider>`), so a new adapter appears without a change here. `generation.image` is listed by hand because images use the `AI` binding, not an adapter.

`credits` appears only on an available capability that asks for confirmation. Today that is `generation.image`, once its price is approved.

## Confirming an image (#838)

`POST /api/chats/:chatId/messages`, `POST /api/generate` and `POST /api/iterate` make an image only when the request carries

```json
{ "confirm": { "credits": 3, "operationId": "a new id for each action, 16 to 100 letters, digits, - or _" } }
```

`credits` must equal the price in this inventory (3 is only an example). Send the same `operationId` when retrying the same action. The server checks in this order, before it saves or sends anything:

| Refusal | `details.reason` |
| --- | --- |
| 503: not offered here, or no approved price | the inventory's reason, `price_missing` today |
| 503: no approved spend ceiling | `ceiling_missing` |
| 409: no confirmation | `confirmation_required` |
| 409: the price is not the current one | `price_changed` |
| 402: no funded balance, or too little left | `unfunded`, `insufficient` |
| 429: the account, or everyone together, reached the spend ceiling | `spend_ceiling` |
| 409: the id was used for a different request | `operation_reused` |
| 409: the same request again | `already_submitted` while it is unresolved, `already_finished` after |

A message sent again with its `operationId` gets the first one's saved message and reply (200, `replayed: true`), and nothing is made or charged. The page also sends `seen`, the newest message it shows (`null` for none): after a reload the id is lost, so the same message again is a repeat while its reply has not been shown, and a new request once it has. `POST /api/generate` and `POST /api/iterate` keep no link from an operation to its image, so they only answer `already_finished`; no page uses them.

The credits are reserved first. A usable image settles the full price. A failure after the model answered charges nothing. If the Worker stops midway, or the call to the model fails without an answer, nobody knows whether it was billed: the credits stay reserved until someone resolves them, and nothing clears them automatically. After 15 minutes the account sees them under Settings, and the admin recovery report counts them. An admin can settle one once the provider's own records show what happened ([credits left reserved](super-admin.md#credits-left-reserved)).

**Spend ceiling (#547).** `spendCeiling` in `worker/services/pricing.ts` holds the most credits one account, and all accounts together, may spend in a rolling number of days. It is checked in the statement that reserves the credits, so simultaneous requests cannot pass it together. Unresolved reservations always count, however old, so one that nobody settles uses up part of the ceiling and keeps the admin recovery report at "degraded". A request the model answered counts even when no image could be saved, though the person is not charged. Breakdown and scene-command requests reserve no credits, so the ceiling does not cover them. None is approved, so images stay off even with a price.

3D from a prompt (`mode` 3D or CAD) is refused, and an old job of that kind cannot be retried. Objects and worlds in Studio are refused with `price_missing` until the owner approves their prices: they are provisional (`studioJobs` in `pricing.ts`). After that they are refused with `ceiling_missing` until a spend ceiling is approved. Each job then reserves its price and counts towards the ceiling ([credit-lifecycle.md](credit-lifecycle.md)).

To offer images, the owner approves a price, adds one `image` / `workersai` row to `worker/services/pricing.ts`, approves a spend ceiling there, and funds balances.

### Command rail, stills and our own machines (#1143)

| Id | Read by | Today |
| --- | --- | --- |
| `analysis.commands` | The command rail, which says before anyone types when it is not available | Available everywhere: fixed rules read simple changes, with no binding or model ([takes-and-command-rail.md](takes-and-command-rail.md)) |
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
- **Other routes.** Only the image and prompt-to-3D routes read the inventory. Every other route keeps its own checks.
- **The command rail only informs.** Send still asks the server, which refuses for itself.
