# Assistance models (#6, #132)

The brief breakdown may send only the model ids on the versioned list in
`worker/services/assistanceModels.ts` (`ASSISTANCE_MODEL_LIST_VERSION`
`2026-12-12.1`), and only those the runtime policy allows. The default policy
follows the 2026-12-12 draft amendment on #372 and the #6 replacement
milestone: a Workers AI binding is hosted model execution, so a configured
binding yields **zero model calls** and manual authoring stays the path. Any
refused id fails closed before a run is stored, quoted or dispatched, and every
refusal ends with the same manual next step: "Write the breakdown rows by
hand; nothing was charged."

| Case | Route (create, retry) | Dispatch (`defaultBreakdownModel`) | `GET /api/capabilities` |
| --- | --- | --- | --- |
| No `AI` binding | 503 `binding_missing`, no row | not reached | `unconfigured` / `binding_missing` |
| Binding present, host not allowed by the runtime policy (the default), or a policy that cannot answer | 503 `runtime_not_permitted`, no row | refused before `env.AI.run` | `disabled` / `runtime_not_permitted`, "Brief breakdown does not run here. You can still write it by hand." |
| Binding present, policy allows the host, model retired | 503 `model_retired`, no row | refused before `env.AI.run` | `disabled` / `model_retired` |
| Binding present, id not listed, listed for another role, or a list record of unexpected shape | 503 `model_not_allowed`, no row | refused before `env.AI.run` | `disabled` / `model_not_allowed` |
| Policy allows the host and the model is listed and available | runs as before | calls the binding | `available` / `ok` |
| Model retired after the route check, before dispatch | 503; the run is kept as `failed` with `{breakdownId, capability, reason}` | refused before `env.AI.run` | follows the list |

An absent binding is checked first and keeps its own reason, so a deployment
that lacks the binding is never reported as a model refusal.
Proof: `worker/test/breakdown-model-list.test.ts` (fake binding, zero calls
for every refused id) and `worker/test/capabilities.test.ts`.

## Catalog evidence (read 2026-12-11, rechecked 2026-12-12)

Sources: the Workers AI models catalog
(<https://developers.cloudflare.com/workers-ai/models/>), the Cloudflare
changelog (<https://developers.cloudflare.com/changelog/>) and the Workers AI
JSON mode page (updated 2026-09-14). Read through Cloudflare's documentation search, not a live
account: what a given account can call is still unverified.

Recheck on 2026-12-12, same method: the 2026-05-08 deprecation notice lists
`@cf/meta/llama-3.1-8b-instruct` under "Models deprecated on May 30, 2026";
the errors page gives HTTP 410, code 5028, for a deprecated model; the
`mistral-small-3.1-24b-instruct` page shows no planned deprecation, and the
model is absent from the 2026-11-05 notice (models deprecated on
2026-11-20). Both list entries match the documentation.

| Model id | Used for | Catalog status on 2026-12-11 | Notes |
| --- | --- | --- | --- |
| `@cf/meta/llama-3.1-8b-instruct` | Breakdown text (configured) | **Deprecated**, retired 2026-05-30 (changelog 2026-05-08) | Deprecated models answer HTTP 410, error 5028. Still named on the JSON mode page. Listed as `retired`. |
| `@cf/mistralai/mistral-small-3.1-24b-instruct` | Breakdown vision (configured) | Active, no deprecation notice | $0.351 / $0.555 per M tokens in/out, 128k context. Listed as `available`; its register row is unconfirmed, so `assertProvider` still refuses it. |

Candidates for the text role. Not added to the list, because choosing one is an
owner decision (model, terms and price):

| Model id | Catalog status | Price per M tokens in/out | Context | JSON mode page | Notes |
| --- | --- | --- | --- | --- | --- |
| `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | Active | $0.293 / $2.253 | 24k | Listed | Llama 3.3 licence |
| `@cf/google/gemma-4-26b-a4b-it` | Active; named replacement in the May and November deprecation notices | $0.10 / $0.30 | 256k | Not listed | Vision, function calling; Gemma 4 licence |
| `@cf/qwen/qwen3.8-27b` | Active; named replacement | not recorded | 262k | Not listed | Vision |
| `@cf/meta/llama-3.1-8b-instruct-fast` | Active | not recorded | not recorded | Not listed | Same family as the retired id |

A candidate is adopted by adding its row to `assistanceModels`, bumping the
list version, setting `BREAKDOWN_MODEL`, recording its terms in
`docs/providers.md` and a price row in `pricing.ts`, then replaying the
recorded cases (`evals/breakdown/`) against the new response shape.

## Runtime policy

S01 owns the runtime policy (#372). Its interface is not published yet, so
`localRuntimePolicy` stands in. Since 2026-12-12 it is `local-adapter/2`,
following the draft amendment on #372 ("A direct Workers AI binding executes
a hosted model") and the #6 replacement milestone ("A configured Workers AI
binding or cloud API key yields zero model calls and no reservation"): it
allows no hosted host. `local-adapter/1` (Workers AI allowed) is kept only as
`workersAiAllowedPolicy`, for tests that model an owner re-allowing a host.

A policy that throws, answers anything but `true`, or lacks `allowsHost` is
treated as a refusal. When S01 publishes the policy,
`AssistanceRuntimePolicy.allowsHost` is the one seam to replace; the list and
the guards do not change. No environment variable selects the policy, so
permission stays with S01's contract.

## Quote

The quote is read through the existing price table (`priceFor` in
`worker/services/pricing.ts`). S12's rate catalog (`shared/pricing/`, #401) is
not wired in; a test uses it with fake cards only, to show that a missing rate
is `unavailable`, never free, and that `canSubmit` refuses it. `assistanceReadiness` reports binding, model
decision and quote separately: a refused model has no quote, and an allowed
model whose provider has no price row reads `price_missing`. The
`GET /api/breakdowns/price` response is unchanged.

## Binding diff for release review (not applied)

Named environments omit the `AI` binding on purpose (`wrangler.toml`: "AI is
deliberately absent here until model/access/terms are approved"). This is the
change a release reviewer would apply to preview once the model, access and
terms are approved. It is not applied here. Applying it alone would still
read `disabled` / `runtime_not_permitted` under the current policy, and
`model_retired` until the text model is replaced. The 2026-12-12 drafts on
#6 and #372 supersede the paid preview this diff was prepared for.

```diff
 [env.preview.vars]
 ENVIRONMENT = "production"
 PUBLIC_ORIGIN = ""
+
+[env.preview.ai]
+binding = "AI"
```

`scripts/deployment/preflight.ts` already compares the effective bindings per
target (`AI_BINDING`, `GATEWAY_WITHOUT_AI`), so the diff shows up there before
any deploy.

## Other callers of the retired id (handoffs)

The same retired id is used outside the breakdown. These belong to their
owners and are unchanged here:

- `worker/services/sceneCommands.ts` (`COMMAND_MODEL`)
- `worker/services/generation.ts` (`TEXT_MODEL`, prompt refinement)
