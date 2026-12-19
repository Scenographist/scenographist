# Private resource plan and cost review (SCENO-INT-18, #598)

Status: a plan only. Nothing was created, deployed, bought or downloaded. Every
provisioning step is `not-approved`. The owner approves each step before
anything is created.

| What | Where |
|---|---|
| Plan (data) | [resource-plan.json](resource-plan.json) |
| Schema | `schemas/intelligence/resource-plan.schema.json`, id `https://scenographist.invalid/intelligence/resource-plan-v1`, contract `scenographist.intelligence.resource-plan/1` |
| Checker | `scripts/intelligence/resource-plan.mjs` |
| Tests | `scripts/intelligence/resource-plan.test.mjs` |
| Fixtures | `scripts/intelligence/fixtures/int-18/` |
| Example config (not deployable) | `deployment/intelligence/wrangler.intelligence.example.toml` |
| Identities and kill switch | [authority-matrix.json](authority-matrix.json), [authority.md](authority.md) (SCENO-INT-02) |

## The plan

The intelligence stack is separate from production. It shares no Worker,
database, bucket, queue, binding, secret or id with it. All names start with
`sceno-intel-`; all bindings and secret names start with `INTEL_`.

| Plan id | Kind | Name | Binding | Authority resource | Issue |
|---|---|---|---|---|---|
| `worker` | Worker | `sceno-intel-ingest` | – | `ingestion-endpoint` | #599 |
| `d1-metadata` | D1 | `sceno-intel-metadata` | `INTEL_DB` | `metadata-store` | #600 |
| `r2-objects` | R2, private | `sceno-intel-objects` | `INTEL_OBJECTS` | `object-store` | #602 |
| `r2-quarantine` | R2, private | `sceno-intel-quarantine` | `INTEL_QUARANTINE` | `quarantine` | #599 |
| `queue-processing` | Queue | `sceno-intel-processing` | `INTEL_QUEUE` | `queue` | #601 |
| `dlq-processing` | Dead-letter queue | `sceno-intel-processing-dlq` | – | `dlq` | #601 |
| `access` | Access application | `sceno-intel-access` | – | – | #599 |

**Account.** Unknown. Which Cloudflare account holds the stack is an owner
decision. A separate account from production is preferred. The plan holds the
placeholder `REPLACE_WITH_INTELLIGENCE_ACCOUNT_ID`.

**Worker.** No `workers.dev` URL, no preview URLs, no routes. Its only way in is
the Access application. Its entry file `intelligence-worker/src/index.ts` is
proposed by #599 and does not exist yet.

**Queue.** At most 3 retries (the checker allows at most 10), batches of 10, 5
second batch timeout. Failed messages go to `sceno-intel-processing-dlq`.
Nothing consumes the dead-letter queue. Replay needs the owner's approval
(authority rule R-14).

**Access.** Default deny. Two policies:

- `sceno-intel-machines` (service auth): the collector and the reviewer, each
  with its own service token. These are the two ingestion writers of the
  authority matrix. The Worker still verifies every signed request.
- `sceno-intel-owner` (allow): the owner, signed in interactively.

The producer (CI jobs) and the local agent cannot reach the Worker. Nothing is
public. The hostname is unknown and held as a placeholder.

**Secrets.** Names only. No value is in the repository. Each is held on its
holder's machine, in its key store. The Worker holds no secret: the public
halves of the signing keys and the Access audience are configuration.

| Name | Holder | Rotation |
|---|---|---|
| `INTEL_COLLECTOR_SIGNING_KEY` | collector | 90 days |
| `INTEL_REVIEWER_SIGNING_KEY` | reviewer | 90 days |
| `INTEL_COLLECTOR_ACCESS_CLIENT_SECRET` | collector | 90 days |
| `INTEL_REVIEWER_ACCESS_CLIENT_SECRET` | reviewer | 90 days |
| `INTEL_COLLECTOR_GITHUB_READ_TOKEN` | collector | 30 days |

On compromise the owner revokes the key id or token and the holder makes a new
one. The producer, the local agent and the owner hold no intelligence secret,
as the authority matrix says.

**Cron triggers.** Two, each a fixed minute:

- `23 3 * * *`: outbox and partial-write reconciliation, daily (#600, #601).
- `41 4 * * 0`: retention report, weekly (#602). It reports only.

Each run checks the kill switch first.

**Kill switch.** One row in the intelligence D1 database. It starts
**engaged**. While engaged it stops the ingestion endpoint, the queue consumer,
the cron triggers, GPU use by the local agent and local installs.

- Engage: the reviewer (signed request) or the owner.
- Release: the owner only, after an interactive sign-in. No machine key can
  release it. This matches rules R-11 and R-15 of the authority matrix.

#599, #601 and #616 implement the reads. This plan only declares them.

## Cost review

**Nothing is priced.** The repository records no price for Workers requests,
D1, R2, Queues, Cron Triggers or Access. `docs/pricing-catalog.md` covers
Workers AI models only, which this stack does not use. So every budget line is
`unknown`, with the reason. No price was invented.

| Resource | Status | Assumed volume (an assumption, not a measurement) |
|---|---|---|
| `worker` | unknown | 2,000 requests a day |
| `d1-metadata` | unknown | 1 GB stored; 50,000 rows written a day |
| `r2-objects` | unknown | 10 GB stored |
| `r2-quarantine` | unknown | 2 GB stored |
| `queue-processing` | unknown | 5,000 messages a day |
| `dlq-processing` | unknown | 10 messages a day |
| `access` | unknown | the owner and two service tokens |

**Ceiling.** 0 USD a month, status `placeholder`. No spending is approved. The
owner sets the amount in the `set-budget` step; the status then becomes
`owner-set`.

**What the checker computes.** The sum of `estimate` lines must not exceed the
ceiling. Today the sum is 0 and the ceiling is 0. Every `unknown` line must be
listed in `budget.unknownResources`. An `estimate` must cite a price source that
exists in the repository; otherwise `estimate-basis-missing`.

**What the owner must confirm on the provider's pricing pages before
approval:**

1. Which account holds the stack, and its current Workers plan.
2. Workers: price per request and per CPU time, and any included allowance.
3. D1: storage, rows read and rows written, and any included allowance.
4. R2: storage per GB-month, Class A and Class B operations, egress terms.
5. Queues: whether the plan includes Queues, and the price per operation.
6. Access: whether the owner plus two service tokens fit the Zero Trust plan
   without a charge.
7. Cron Triggers: whether they cost anything beyond their Worker requests.
8. Currency and tax on the invoice.
9. That a billing notification or spending limit exists for the ceiling. This
   plan cannot read billing settings; their state is unknown.

To record a price, change a line to `kind: "estimate"` with the amount, the
currency and a `basis.source` that is a committed file (for example a dated
pricing note with its source and read date), in a reviewed pull request.

## Approval procedure

Every step in `approvals.steps` starts as `not-approved` with `approval: null`:
`provision-worker`, `provision-d1`, `provision-r2`, `provision-queues`,
`provision-access`, `store-secrets`, `set-budget`, `first-deploy`.

1. The owner reads this document and the cost review, and confirms prices on
   the provider's pages.
2. The owner sets the ceiling, then records approval for one step in a pull
   request: `status: "approved"` and
   `approval: { "by": "owner", "at": "<UTC time, YYYY-MM-DDTHH:MM:SSZ>", "reference": "<issue comment or PR>" }`.
3. The checker refuses an approved step without that record
   (`approval-without-record`), a record by anyone but the owner, and a record
   on a step that is not approved (`approval-inconsistent`).
4. Only after the pull request is merged does the owner create that resource,
   by their normal process, and replace the matching placeholder in the plan
   and the example file in a further pull request.

Approval is the owner's act (authority rule R-14, `human-interactive`). No
script in this repository creates a resource.

## The checker

```
node scripts/intelligence/resource-plan.mjs            # the committed plan
node --test scripts/intelligence/resource-plan.test.mjs
```

Exit 0: no finding. Exit 1: findings (listed on stderr; JSON on stdout).
Exit 2: an input could not be read.

Production names are read from the tree when the check runs: every name,
binding and id in `wrangler.toml` and `cloudflare-pages/wrangler.toml`, the
field names of `Env` in `worker/env.ts` and the keys of `.dev.vars.example`. No
production name is written into the checker.

| Finding | Meaning |
|---|---|
| `schema-violation` | The plan does not match its closed schema (includes unknown fields). |
| `name-collides-with-production` | A name or binding equals a production one, or the prefix overlaps a production name. |
| `name-outside-prefix` | A name lacks `sceno-intel-`, or a binding or secret name lacks `INTEL_`. |
| `shared-resource-id` | An id equals a production id, or two plan resources share a name or id. |
| `authority-resource-mismatch` | A resource does not map to its store in the authority matrix. |
| `queue-without-dlq` | A queue has no declared dead-letter queue, or is its own. |
| `unbounded-retries` | Retries are missing or above 10. |
| `secret-value-present` | A field or string looks like a secret value. |
| `unknown-identity` | A holder, Access include or kill-switch entry is not an identity of the matrix. |
| `secret-holder-not-permitted` | A human or an untrusted identity holds a secret. |
| `access-public` | No Access application, a bypass policy, an empty include, or an include of everyone. |
| `access-identity-not-permitted` | A service token for a non-writer, or an owner login for a machine. |
| `worker-public-url` | `workers.dev`, preview URLs or routes are on. |
| `bucket-public` | A bucket is public. |
| `cron-missing`, `cron-unbounded`, `cron-ignores-kill-switch` | No cron; more than 4, or not a fixed minute at most hourly; a cron that does not stop for the kill switch. |
| `budget-ceiling-missing`, `budget-currency-mismatch`, `budget-exceeded` | No ceiling amount; currencies differ; estimates above the ceiling. |
| `budget-line-mismatch`, `budget-unknowns-unlisted`, `estimate-basis-missing` | Not exactly one line per resource; unknown lines not listed; an estimate without a repository source. |
| `kill-switch-missing`, `kill-switch-incomplete`, `kill-switch-initially-released` | No kill switch; it does not stop ingestion, queue, cron and GPU; it starts released. |
| `kill-switch-engage-not-authorized`, `kill-switch-release-not-owner` | An engager the matrix does not grant; a releaser other than the owner. |
| `approval-without-record`, `approval-inconsistent`, `approval-step-missing`, `approval-step-invalid` | See the approval procedure; every resource needs a provision step, and spend and secrets need their steps. |
| `placeholder-real-looking` | An account id, database id or hostname is not a `REPLACE_WITH_...` placeholder. |
| `example-config-drift` | The example file differs from the plan, adds a key, a route or an environment table, or cannot be read. |

## The example configuration

`deployment/intelligence/wrangler.intelligence.example.toml` writes the plan as
a Wrangler file, so the owner can see it in the familiar form. It cannot
deploy:

- `account_id` and `database_id` are placeholders;
- `main` names a file that does not exist yet;
- no `workers.dev`, no preview URLs, no routes, no environment tables.

Wrangler finds only `wrangler.toml`, `wrangler.json` or `wrangler.jsonc` by
default. No workflow, package script or file in `scripts/deployment/` names
this file; a test checks that. The deployment tests in `scripts/deployment/`
read the root `wrangler.toml` only and do not enumerate other Wrangler files.
`deployment/` already holds committed examples (`intent.example.json`); local
intents and secrets files there are ignored by Git.

## Failure handling

- A production source that cannot be read completely (multi-line strings,
  dotted or quoted name keys, names in inline tables, a missing file) stops the
  check with `PRODUCTION_SOURCE_UNREADABLE`. An unknown kind of file stops it
  with `PRODUCTION_SOURCE_UNSUPPORTED`. It never checks against a partial list.
- An authority matrix that fails its own lint stops the check with
  `MATRIX_INVALID`.
- A missing or unparsable plan stops with `PLAN_UNREADABLE`; a missing example
  file with `EXAMPLE_UNREADABLE`.
- A malformed plan does not crash the checker. It returns findings, starting
  with `schema-violation`.

## Limitations

- Prices, the account, the hostname, plans, quotas and billing settings are
  unknown. They are not in the repository and were not looked up.
- The checker compares names and ids found in the repository. It cannot see
  resources that exist in an account but are not declared here.
- Value detection is a heuristic. It finds long key-like strings in secret
  entries and well-known credential shapes anywhere in the plan. It cannot
  prove that no secret is present.
- The kill switch, Access verification and DLQ handling are declared here and
  implemented by later issues (#599, #601, #616). This plan does not prove they
  work.
- Cron bounds allow at most one run an hour per trigger and at most 4 triggers.
  They say nothing about how long a run takes.

## Rollback

Revert the pull request. Nothing outside the repository changes: no resource,
setting, deployment or stored data was created.
