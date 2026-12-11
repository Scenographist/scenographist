# Assistance models (#6, #132)

The brief breakdown may send only the model ids on the versioned list in
`worker/services/assistanceModels.ts` (`ASSISTANCE_MODEL_LIST_VERSION`
`2026-12-11.1`), and only those the runtime policy allows. Any other id
fails closed before a run is stored, quoted or dispatched:

| Case | Route (create, retry) | Dispatch (`defaultBreakdownModel`) | `GET /api/capabilities` |
| --- | --- | --- | --- |
| No `AI` binding | 503 `binding_missing`, no row | not reached | `unconfigured` / `binding_missing` |
| Binding present, model retired | 503 `model_retired`, no row | refused before `env.AI.run` | `disabled` / `model_retired` |
| Binding present, id not listed, listed for another role, or host denied by policy | 503 `model_not_allowed`, no row | refused before `env.AI.run` | `disabled` / `model_not_allowed` |
| Binding present, model listed and available | runs as before | calls the binding | `available` / `ok` |

An absent binding is checked first and keeps its own reason, so a deployment
that lacks the binding is never reported as a model refusal.
Proof: `worker/test/breakdown-model-list.test.ts` (fake binding, zero calls
for every refused id) and `worker/test/capabilities.test.ts`.

## Catalog evidence (read 2026-12-11)

Sources: the Workers AI models catalog
(<https://developers.cloudflare.com/workers-ai/models/>), the Cloudflare
changelog (<https://developers.cloudflare.com/changelog/>) and the Workers AI
JSON mode page (updated 2026-09-14). Read through Cloudflare's documentation search, not a live
account: what a given account can call is still unverified.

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
`localRuntimePolicy` (`local-adapter/1`) stands in: it allows Cloudflare-hosted
Workers AI models for assistance and denies every other host. When S01
publishes the policy, `AssistanceRuntimePolicy.allowsHost` is the one seam to
replace; the list and the guards do not change.

## Quote

The quote is read through the existing price table (`priceFor` in
`worker/services/pricing.ts`). `assistanceReadiness` reports binding, model
decision and quote separately: a refused model has no quote, and an allowed
model whose provider has no price row reads `price_missing`. The
`GET /api/breakdowns/price` response is unchanged.

## Binding diff for release review (not applied)

Named environments omit the `AI` binding on purpose (`wrangler.toml`: "AI is
deliberately absent here until model/access/terms are approved"). This is the
change a release reviewer would apply to preview once the model, access and
terms are approved. It is not applied here, and applying it alone would still
read `disabled` / `model_retired` until the text model is replaced.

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
