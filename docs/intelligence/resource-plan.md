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
| `worker-dlq-metrics` | Worker, no public URL | `sceno-intel-dlq-metrics` | `INTEL_DLQ_METRICS` (service binding of `worker`) | `dlq` | #601 |
| `d1-metadata` | D1 | `sceno-intel-metadata` | `INTEL_DB` (read-write) | `metadata-store` | #600 |
| `d1-keys` | D1 | `sceno-intel-keys` | `INTEL_KEYS` (read-only, SELECT only) | `public-key-registry` | #599 |
| `r2-objects` | R2, private | `sceno-intel-objects` | `INTEL_OBJECTS` | `object-store` | #602 |
| `r2-quarantine` | R2, private | `sceno-intel-quarantine` | `INTEL_QUARANTINE` | `quarantine` | #599 |
| `queue-processing` | Queue | `sceno-intel-processing` | `INTEL_QUEUE` | `queue` | #601 |
| `dlq-processing` | Dead-letter queue | `sceno-intel-processing-dlq` | `INTEL_DLQ` (only in `worker-dlq-metrics`, metrics only) | `dlq` | #601 |
| `owner-alert` | Email send binding | – | `INTEL_OWNER_ALERT` | – | #601 |
| `access` | Access application | `sceno-intel-access` | – | – | #599 |

The public key registry is the only table of `sceno-intel-keys`
(`ingestion_public_keys`, authority resource `public-key-registry`).

**Account.** Unknown. Which Cloudflare account holds the stack is an owner
decision. A separate account from production is preferred; none existed on
2026-12-22. The plan holds the placeholder `REPLACE_WITH_INTELLIGENCE_ACCOUNT_ID`.

**Worker.** No `workers.dev` URL, no preview URLs, no routes. Its only way in is
the Access application. Its entry file `intelligence-worker/src/index.ts` is
from #599. It is tested locally and never deployed from the repository.

**Queue.** At most 3 retries (the checker allows at most 10), batches of 10, 5
second batch timeout. Failed messages go to `sceno-intel-processing-dlq`.

**Dead-letter queue.** Nothing consumes it (`consumer: "none"`). Replay needs
the owner's approval (authority rule R-14). Without a consumer, a message
older than the queue's retention is deleted, so:

- **Retention: 14 days** (`messageRetentionDays`), the Queues maximum (4 days
  by default). Wrangler's config has no key for it: it is set when the queue
  is created (`retentionSetAt: "provisioning"`). It needs the Workers Paid
  plan; the Free plan keeps queue messages 24 hours. The owner confirms the
  plan before approving `provision-queues`. See
  [Queues limits](https://developers.cloudflare.com/queues/platform/limits/).
- **Metrics-only Worker** (`metricsWorker`, owner decision of 2026-12-22).
  Every queue binding can send, and there is no metrics-only one
  ([Queues JavaScript APIs](https://developers.cloudflare.com/queues/configuration/javascript-apis/)).
  So a second Worker, `sceno-intel-dlq-metrics`, alone holds the producer
  binding `INTEL_DLQ`, and answers one RPC method, `metrics()`:
  `backlogCount`, `backlogBytes` and `oldestMessageTimestamp`. The ingestion
  Worker reaches it through the service binding `INTEL_DLQ_METRICS` and holds
  nothing that can send to the dead-letter queue. The checker refuses a
  producer there (`dlq-metrics-binding-invalid`). Messages reach that queue
  only through the processing consumer's `dead_letter_queue`. It has no
  route, public URL, cron, secret or API token, and it is deployed before the
  ingestion Worker, whose service binding names it. See
  [queue-dlq.md](queue-dlq.md).
- **Daily status.** Its own daily cron (`17 3 * * *`) writes the depth, bytes and
  oldest message's age, with the time it recorded them, to the `dlq_status`
  row in `sceno-intel-metadata`, which the owner reads. Messages older than
  10 days (`expiryWarningDays`), 4 days before they would be deleted, raise an
  owner alert, at most once a day. The checker requires the cron to be daily
  and the warning plus that one-day interval to be below the retention, so a
  message is flagged at least once before it expires. This cron keeps running
  while the kill switch is engaged (see the kill switch below).

**Owner alert.** A Cloudflare `send_email` binding, `INTEL_OWNER_ALERT`,
restricted with `destination_address` to one verified address that the
owner adds and verifies at provisioning (step `provision-owner-alert`: verify
the destination address and set up the sending domain or Email Routing).
Cloudflare refuses any other recipient (`E_RECIPIENT_NOT_ALLOWED`), and sends
to verified destination addresses are free on every plan
([send bindings](https://developers.cloudflare.com/email-service/configuration/send-bindings/),
[destination addresses](https://developers.cloudflare.com/email-service/configuration/destination-addresses/)).
The address never enters the repository: the plan and the example file hold
`REPLACE_WITH_OWNER_ALERT_ADDRESS`, and the checker refuses anything else.
Messages carry codes and counts only: no payloads, no ids beyond the resource
name, no free text from records. Two uses: dead-letter messages older than 10
days (the daily dead-letter check, at most once a day) and the reviewer
engaging the kill switch. The sender and recipient are Worker variables,
`INTEL_ALERT_FROM` and `INTEL_ALERT_TO` (`addressVariables`), set at
provisioning and never committed; the checker requires exactly those names.

**Access.** Default deny. Two policies:

- `sceno-intel-machines` (service auth): the collector and the reviewer, each
  with its own service token. These are the two ingestion writers of the
  authority matrix. The Worker still verifies every signed request.
- `sceno-intel-owner` (allow): the owner, signed in interactively. This is
  also how the owner adds or revokes ingestion public keys.

The producer (CI jobs) and the local agent cannot reach the Worker. Nothing is
public. The hostname is unknown and held as a placeholder.

**Secrets.** Names only. No value is in the repository. Each is held on its
holder's machine, in its key store. The Worker holds no secret: the public
halves of the signing keys and the Access audience are configuration.

**Public key registry.** The public halves of the collector and reviewer
signing keys live in the D1 table `ingestion_public_keys` of its own
database `sceno-intel-keys` (`publicKeyRegistry`, plan id `d1-keys`), one row
per key id (`schemas/intelligence/ingestion-public-keys.schema.json`). Only
the owner adds or revokes rows (authority rule R-19 on
`public-key-registry`).

What is enforced where: the matrix gives no machine identity a write rule on
`public-key-registry` (lint I-06), which is policy. A D1 binding covers the
whole database and cannot be made read-only, so the registry has a database
of its own, `sceno-intel-keys`, bound by the Worker only as `INTEL_KEYS` and
declared read-only: the Worker runs only `SELECT` through it, and #599 owns a
static test that fails on any other statement through `INTEL_KEYS`. The
Worker's read-write binding `INTEL_DB` reaches `sceno-intel-metadata` only,
so a bug or an injection in the batch write path cannot touch keys. The
residual risk is a Worker code bug that writes through `INTEL_KEYS`; #599's
static test and code review cover it. The owner writes key rows
interactively, in the D1 console after a dashboard sign-in.

The ingestion Worker reads the table and may cache it per isolate for at most 60
seconds (`maxCacheSeconds`, the matrix's `maxRegistryCacheSeconds`), so a
revoked key is refused within 60 seconds. A `[vars]` value or a bundled file
was not chosen: revoking a key would then need a redeploy.

| Name | Holder | Rotation |
|---|---|---|
| `INTEL_COLLECTOR_SIGNING_KEY` | collector | 90 days |
| `INTEL_REVIEWER_SIGNING_KEY` | reviewer | 90 days |
| `INTEL_COLLECTOR_ACCESS_CLIENT_SECRET` | collector | 90 days |
| `INTEL_REVIEWER_ACCESS_CLIENT_SECRET` | reviewer | 90 days |
| `INTEL_COLLECTOR_GITHUB_READ_TOKEN` | collector | 30 days |

On compromise the owner revokes the key id (refused within 60 seconds) or
token and the holder makes a new one. The producer, the local agent and the owner hold no intelligence secret,
as the authority matrix says.

**Cron triggers.** Three, each a fixed minute:

- `17 3 * * *`: the dead-letter check, daily (#601). It reads
  `INTEL_DLQ_METRICS.metrics()`, writes the `dlq_status` row and raises the
  expiry alert. It does nothing else.
- `23 3 * * *`: outbox and partial-write reconciliation, dispatch and the
  stuck-queued sweep, daily (#600, #601).
- `41 4 * * 0`: retention report, weekly (#602). It reports only. See [the storage rehearsal](evidence-storage.md) and [the owner commissioning checklist](owner-commissioning.md).

Each run checks the kill switch first, except the dead-letter check, which
the owner exempted (below).

**Kill switch.** One row in the intelligence D1 database. It starts
**engaged**. While engaged it stops the ingestion endpoint, the queue consumer,
the cron triggers, GPU use by the local agent and local installs.

- Engage: the reviewer, with a signed `kill-switch` request
  (`POST /v1/batches/kill-switch`, scheme `sceno-ed25519-v1`, verified by
  `verifyIngestionRequest`; body `sceno.intelligence.kill-switch/v1`), or the
  owner. The request is accepted while the switch is engaged: engaging is
  idempotent and always safe. It alerts the owner.
- Every other ingestion request reads the switch after
  `verifyIngestionRequest` allows it and before any write, not before the
  signature check, so unauthenticated traffic causes no D1 read. Queue
  batches and cron runs read it first; the local agent reads it before GPU
  use and the collector before a local install.
- Release: the owner only, after an interactive sign-in. No request and no
  machine key can release it. This matches rules R-11 and R-15 of the
  authority matrix.

- Exemption: the dead-letter check (`17 3 * * *`) keeps running while the
  switch is engaged, by the owner's decision on #598, because messages already
  in the dead-letter queue keep ageing towards the 14-day retention whatever
  the switch says. The cron carries `stopsWhenKillSwitchEngaged: false` and a
  `killSwitchExemption` (task `dlq-monitor`; it allows only
  `dlq-metrics-read`, `dlq-status-write` and `owner-alert-dlq-near-expiry`;
  the owner's decision with time and reference), and `killSwitch.exemptCrons`
  lists it. The checker accepts no other exempt task, requires the exempt
  cron to be the dead-letter monitoring cron, daily, and not shared with
  another cron, and requires `exemptCrons` to list exactly the exempt crons.

#599, #601 and #616 implement the reads and the exemption's limits. This plan
only declares them.

## Cost review

**Prices are recorded, but no line is estimated.** The owner read the provider's
pages on 2026-12-22:
[prices/cloudflare-2026-12-22.md](prices/cloudflare-2026-12-22.md). At the
assumed volumes the baseline is about 5.03 USD a month before tax, on an
otherwise unused Workers Paid account, with several costs not counted. Every
budget line stays `unknown` because the account is not chosen and the ceiling
is 0: an estimate above 0 would exceed it. The amounts go in with the owner's
`set-budget` approval.

| Resource | Status | Assumed volume (an assumption, not a measurement) |
|---|---|---|
| `worker` | unknown | 2,000 requests a day |
| `worker-dlq-metrics` | unknown | 1 call a day, over the service binding |
| `d1-metadata` | unknown | 1 GB stored; 50,000 rows written a day |
| `d1-keys` | unknown | about 10 key rows, read at most once a minute per isolate |
| `r2-objects` | unknown | 10 GB stored |
| `r2-quarantine` | unknown | 2 GB stored |
| `queue-processing` | unknown | 5,000 messages a day |
| `dlq-processing` | unknown | 10 messages a day |
| `owner-alert` | unknown | at most 2 messages a day (free to a verified address) |
| `access` | unknown | the owner and two service tokens |

**Ceiling.** 0 USD a month, status `placeholder`. No spending is approved. The
owner sets the amount in the `set-budget` step; the status then becomes
`owner-set`. The checker refuses a `placeholder` ceiling that is not 0, and an
`owner-set` ceiling unless the `set-budget` spend step is `approved` with the
owner's record (`owner-value-without-approval`).

**What the checker computes.** The sum of `estimate` lines must not exceed the
ceiling. Today the sum is 0 and the ceiling is 0. Every `unknown` line must be
listed in `budget.unknownResources`. An `estimate` must cite a committed price
record under `docs/intelligence/prices/`; otherwise `estimate-basis-missing`.
Any other file,
including the synthetic test prices in `scripts/intelligence/fixtures/int-18/`,
is refused. Only the tests point the checker at the fixture directory.

**What the owner must confirm on the provider's pricing pages before
approval:**

1. Which account holds the stack, and its current Workers plan.
2. Workers: price per request and per CPU time, and any included allowance.
3. D1: storage, rows read and rows written, and any included allowance.
4. R2: storage per GB-month, Class A and Class B operations, egress terms.
5. Queues: whether the plan includes Queues, and the price per operation;
   and that the plan is Workers Paid, which the 14-day dead-letter retention
   needs (the Free plan keeps queue messages 24 hours).
6. Email: that a sending domain or Email Routing is set up for the owner
   alert, that the destination address is verified, and that sends to it are
   free on the account's plan.
7. Access: whether the owner plus two service tokens fit the Zero Trust plan
   without a charge.
8. Cron Triggers: whether they cost anything beyond their Worker requests.
9. Currency and tax on the invoice.
10. That a billing notification or spending limit exists for the ceiling. This
   plan cannot read billing settings; their state is unknown.

To record a price, add a dated pricing note under `docs/intelligence/prices/`
(the provider page, the price and the date it was read), then change the line
to `kind: "estimate"` with the amount, the currency and that note as
`basis.source`, in a reviewed pull request. The checker confirms only that the
note exists in that directory. It cannot confirm that the price is right; the
owner's review does.

## Approval procedure

Every step in `approvals.steps` starts as `not-approved` with `approval: null`:
`provision-worker`, `provision-d1`, `provision-r2`, `provision-queues`,
`provision-access`, `provision-owner-alert`, `store-secrets`, `set-budget`,
`first-deploy`.

1. The owner reads this document and the cost review, and confirms prices on
   the provider's pages.
2. The owner sets the ceiling and approves `set-budget` in the same pull
   request, then records approval for one step at a time:
   `status: "approved"` and
   `approval: { "by": "owner", "at": "<UTC time, YYYY-MM-DDTHH:MM:SSZ>", "reference": "<issue comment or PR>" }`.
3. The checker refuses an approved step without that record
   (`approval-without-record`), a record by anyone but the owner, a time that
   is not a real UTC instant (for example 30 February or hour 25), and a record
   on a step that is not approved (`approval-inconsistent`). Step ids are
   unique, and each resource is in exactly one provision step.
4. Only after the pull request is merged does the owner create that resource,
   by their normal process. The real account id, database id and Access
   hostname never enter the repository: the plan and the example file keep
   their `REPLACE_WITH_...` placeholders for good (the checker refuses a real
   looking value there with `placeholder-real-looking`, whatever the approval
   state), and the deployable config that holds the real values lives with the
   owner, outside the tree.

Approval is the owner's act (authority rule R-14, `human-interactive`). No
script in this repository creates a resource.

## The checker

```
node scripts/intelligence/resource-plan.mjs            # the committed plan
node --test scripts/intelligence/resource-plan.test.mjs
```

Exit 0: no finding. Exit 1: findings (listed on stderr; JSON on stdout).
Exit 2: an input could not be read.

Production names are read from the tree when the check runs: in
`wrangler.toml` and `cloudflare-pages/wrangler.toml`, the value of every key
the checker lists as a name (`NAME_KEYS`, `NAME_LIST_KEYS`: `name`, `binding`,
`database_name`, `bucket_name`, `queue`, `service`, `pattern`, `route`,
`routes`, `pipeline`, `namespace`, `secret_name`, `dataset` and the others
there) or an id (`ID_KEYS`: `account_id`, `database_id`, `namespace_id`, `id`,
`store_id`, `certificate_id`, `service_id` and the others there). A key that is
on neither list is not read, so a Wrangler binding type added later needs its
keys added to those lists. The checker also reads the
keys of every `[vars]` and `[env.<name>.vars]` table and the names in every
`[secrets]` and `[env.<name>.secrets]` `required` list there. Any other
form that could hide a var, a secret or an environment stops the check with
`PRODUCTION_SOURCE_UNREADABLE` rather than being skipped: a dotted or quoted
key, keys directly in `[env]`, an inline `env`, `vars` or `secrets` (or an
inline table that sets one at any depth), and a table inside `vars` or
`secrets`. The production files use none of these. Last, it reads the field
names of `Env` in `worker/env.ts` and the keys of `.dev.vars.example`. No
production name is written into the checker.

The list of those files is fixed in the checker (`PRODUCTION_SOURCES`), as is
the example file (`EXAMPLE_PATH`). The plan repeats both, but the checker reads
its own list whatever the plan says, and reports `production-sources-mismatch`
if the plan differs. Plan paths may not contain `.` or `..` segments. Before
reading, the checker searches the tree for every file whose name starts with
`wrangler` and ends in `.toml`, `.json` or `.jsonc` (`wrangler.toml`,
`wrangler.jsonc`, `wrangler.production.toml`, `wrangler-staging.json`). It
skips `node_modules` at any depth, `dist` at the root only, directories
starting with a dot, and the synthetic fixtures under
`scripts/intelligence/fixtures/`. If it finds a file that is neither in its
list nor the fixed example file, it stops with `PRODUCTION_SOURCE_UNLISTED`. A new production Wrangler file must be
added to the list, with a test, before the check passes again.

| Finding | Meaning |
|---|---|
| `schema-violation` | The plan does not match its closed schema (includes unknown fields). |
| `production-sources-mismatch` | The plan names production sources or an example file other than the checker's fixed ones. |
| `name-collides-with-production` | A name or binding equals a production one, or the prefix overlaps a production name. |
| `name-outside-prefix` | A name lacks `sceno-intel-`, or a binding or secret name lacks `INTEL_`. |
| `shared-resource-id` | An id equals a production id, or two plan resources share a name or id. |
| `duplicate-resource-id` | Two resources share a plan id, or a resource uses an id an approval step reserves (`budget`, `secrets`, `crons`, `kill-switch`). Each resource needs its own budget line and provision step. |
| `duplicate-binding` | A binding or secret name is used twice. They share the Worker's environment. |
| `authority-resource-mismatch` | A resource does not map to its store in the authority matrix. |
| `queue-without-dlq` | A queue has no declared dead-letter queue, or is its own. |
| `unbounded-retries` | Retries are missing or above 10. |
| `key-registry-missing` | The plan does not declare `publicKeyRegistry`. |
| `key-registry-database-unknown` | The registry's `database` is not a D1 database of the plan. |
| `key-registry-writer-not-owner` | `writers` is not exactly `["owner"]` (a human), or the authority matrix grants `write` or `revoke` on `public-key-registry` to anyone but the owner. |
| `key-registry-writable-binding` | The registry's database is bound other than read-only, its read-only binding names no SELECT-only enforcement and testing issue, it also holds another authority resource, another plan database shares its name or id, a read-write binding declares a read-only enforcement, or a database maps to `public-key-registry` without being the registry's. |
| `key-registry-cache-unbounded` | `maxCacheSeconds` is not a whole number from 1 to 60 (and to the matrix's `maxRegistryCacheSeconds`). |
| `dlq-retention-invalid` | A dead-letter queue's `messageRetentionDays` is not a whole number from 1 to 14. |
| `dlq-metrics-binding-invalid` | A dead-letter queue has no metrics binding, the binding is a producer instead of a service binding to the plan's `metricsWorker`, it is not `metrics-only` with `send` and `sendBatch` forbidden, it reuses a queue's producer binding, or the dead-letter queue is also declared as a queue a writer sends to. |
| `dlq-unmonitored` | No daily status: `monitoring` is missing; its cron is not in the plan or is not daily (read conservatively: a fixed minute and hour, then `* * *`); its D1 database is not in the plan; it does not record the depth, the oldest message's age and `recorded-at`; `expiryWarningDays` is below 1, or the warning plus the 1-day cron interval is not below the retention; or it does not alert the owner alert. |
| `owner-alert-invalid` | No owner alert; `addressVariables` is not exactly `INTEL_ALERT_FROM` and `INTEL_ALERT_TO`; it may send to other recipients or carry payloads; it is not used for the dead-letter warning and the kill switch; or the dead-letter warning may be sent more than once a day. In the example file: a `[[send_email]]` entry without `destination_address`, or with `allowed_destination_addresses` or `allowed_sender_addresses`. |
| `secret-value-present` | A field or string looks like a secret value. |
| `unknown-identity` | A holder, Access include or kill-switch entry is not an identity of the matrix. |
| `secret-holder-not-permitted` | A human or an untrusted identity holds a secret. |
| `access-public` | No Access application, a bypass policy, an empty include, or an include of everyone. |
| `access-identity-not-permitted` | A service token for a non-writer, or an owner login for a machine. |
| `access-owner-path-missing` | No allow policy lets the owner sign in, so nobody could release the kill switch. |
| `worker-public-url` | `workers.dev`, preview URLs or routes are on. |
| `bucket-public` | A bucket is public. |
| `cron-missing`, `cron-unbounded`, `cron-ignores-kill-switch` | No cron; more than 4, or not a fixed minute at most hourly, or a field out of range (day 1-31, month 1-12, weekday 0-6), or a day that exists in no listed month (`5 3 31 2 *`); a cron that does not stop for the kill switch without a valid exemption (task `dlq-monitor`, allows a non-empty subset of `dlq-metrics-read`, `dlq-status-write`, `owner-alert-dlq-near-expiry`, an owner decision with UTC time and reference, the dead-letter monitoring cron, daily, its own expression), a stopping cron that carries an exemption, or `killSwitch.exemptCrons` not listing exactly the exempt crons. |
| `budget-ceiling-missing`, `budget-currency-mismatch`, `budget-exceeded` | No ceiling amount; currencies differ; estimates above the ceiling. |
| `budget-line-mismatch`, `budget-unknowns-unlisted`, `estimate-basis-missing` | Not exactly one line per resource; unknown lines not listed; an estimate that does not cite a price record under `docs/intelligence/prices/`. |
| `owner-value-without-approval` | A placeholder ceiling that is not 0, or an owner-set ceiling without the owner's recorded spend approval. |
| `kill-switch-missing`, `kill-switch-incomplete`, `kill-switch-initially-released` | No kill switch; it does not stop ingestion, queue, cron, GPU and local installs; it starts released. |
| `kill-switch-engage-not-authorized`, `kill-switch-release-not-owner` | An engager the matrix does not grant, or a machine engager whose signed `engageRequestKind` (`kill-switch`) is not an ingestion kind it may post; a releaser other than the owner. |
| `approval-without-record`, `approval-inconsistent`, `approval-step-missing`, `approval-step-invalid` | See the approval procedure; every resource needs a provision step, and spend, secrets and the deployment of both Workers, the crons and the kill switch need their steps. |
| `placeholder-real-looking` | The owner alert's destination address (plan `destinationAddress`, example `destination_address`) is anything but `REPLACE_WITH_OWNER_ALERT_ADDRESS`. An account id, database id or hostname is not a `REPLACE_WITH_...` placeholder, or the placeholder carries a UUID, a 32-hex id, a run of more than 7 hexadecimal characters, more than 8 characters in total in `_`-separated segments made only of 0-9 and A-F, or more than 4 digits. The last two stop an id split into short chunks. Checked in the plan and in the example file. |
| `example-config-drift` | The example file differs from the plan, adds a key, a route or an environment table, or cannot be read (an address key such as `destination_address` inside an inline table cannot be read). `compatibility_date` (a real `YYYY-MM-DD`) and `compatibility_flags` (flag names) are accepted only at the top level, and `migrations_dir` (a relative repository path) only in a `[[d1_databases]]` entry; anywhere else, or in another shape, they are drift. Keys are compared inside their table entry, so a binding moved to another table, or swapped between two buckets, is drift. |

## The example configuration

`deployment/intelligence/wrangler.intelligence.example.toml` writes the plan as
a Wrangler file, so the owner can see it in the familiar form. It cannot
deploy:

- `account_id`, both `database_id` values and the owner alert's
  `destination_address` are placeholders;
- nothing in the repository builds or deploys the Worker that `main` names;
- no `workers.dev`, no preview URLs, no routes, no environment tables.

It also declares the dead-letter metrics binding (`[[services]]`
`INTEL_DLQ_METRICS` on `sceno-intel-dlq-metrics`) and the owner alert
(`[[send_email]]` `INTEL_OWNER_ALERT`). The 14-day dead-letter retention has
no Wrangler key; it is a provisioning setting, recorded in the plan only.

`deployment/intelligence/wrangler.intelligence-dlq-metrics.example.toml` is the
metrics Worker's own file: its top level and one `[[queues.producers]]` entry.
It is checked the same way, at its own fixed path (`METRICS_EXAMPLE_PATH`), and
what follows holds for both files.

Wrangler finds only `wrangler.toml`, `wrangler.json` or `wrangler.jsonc` by
default. The checker's config search does find this file by its name and
accepts it only at its fixed path. No workflow, package script or file in `scripts/deployment/` names
this file; a test checks that. The deployment tests in `scripts/deployment/`
read the root `wrangler.toml` only and do not enumerate other Wrangler files.
`deployment/` already holds committed examples (`intent.example.json`); local
intents and secrets files there are ignored by Git.

The checker compares the plan with the example file. A separate test,
`scripts/intelligence/resource-plan-worker.test.mjs`, compares both with the
Worker's source: the entry file and migrations directory exist, the `Env`
interface declares exactly the plan's bindings and address variables, and the
crons the code handles are exactly the plan's. It reads the source as text and
runs none of it. A binding or cron added on one side only fails the test.

## Failure handling

- A production source that cannot be read completely (multi-line strings,
  dotted or quoted name keys, a name or id in an inline table, alone or inside
  a list such as `d1_databases = [ { database_name = "x" } ]`, whether its key
  is bare, quoted, escaped (`"database\u005fname"`) or the last part of a dotted
  key (`{ x.database_name = ... }`), a string escape
  the reader does not decode such as `\U`, a missing file) stops the check with
  `PRODUCTION_SOURCE_UNREADABLE` and exit 2. An unknown kind of file stops it
  with `PRODUCTION_SOURCE_UNSUPPORTED`. A Wrangler config in the tree that the
  checker does not list stops it with `PRODUCTION_SOURCE_UNLISTED`. The list of
  sources is fixed in the checker; the plan cannot shorten it.
- An authority matrix that fails its own lint stops the check with
  `MATRIX_INVALID`.
- A missing or unparsable plan stops with `PLAN_UNREADABLE`; a missing example
  file with `EXAMPLE_UNREADABLE`.
- A malformed plan does not crash the checker. It returns findings, starting
  with `schema-violation`.

## Limitations

- The account, the hostname, and the chosen account's plan, quotas and billing
  settings are unknown. Prices are a dated reading by the owner that the
  checker does not verify.
- The checker compares names and ids found in the repository. It cannot see
  resources that exist in an account but are not declared here.
- Value detection is a heuristic. It finds long key-like strings in secret
  entries and well-known credential shapes anywhere in the plan. It cannot
  prove that no secret is present.
- The kill switch, Access verification and DLQ handling are declared here and
  implemented by later issues (#599, #601, #616). This plan does not prove they
  work.
- The stack starts engaged. While it is engaged no queue consumer runs, so
  nothing new reaches the dead-letter queue, but the exempt dead-letter check
  still refreshes the `dlq_status` row and sends the expiry alert, so messages
  already there are flagged before they expire. The plan declares the
  exemption's limits; whether the Worker keeps to them (it reads metrics,
  writes one row and sends one alert, nothing else) is for #601 to implement
  and test. The row carries the time it was recorded, so a stale row (the
  check failing) is visible.
- The metrics Worker's isolation, the 60-second registry cache,
  the switch read order and the alert content are declared here; #599 and
  #601 implement and test them.
- Cron bounds allow at most one run an hour per trigger and at most 4 triggers.
  They say nothing about how long a run takes.
- The config search skips `node_modules`, a root `dist`, directories that
  start with a dot and the synthetic fixtures. A Wrangler file placed in one of
  those, or a config file whose name does not start with `wrangler` (passed to
  Wrangler with `--config`), is not found.
- Approval records are self-attested. The checker checks that an approved step
  has an owner record with a real UTC time and a reference. It does not check
  that the time is plausible (a date in 1970 or 2099 is accepted), that the
  reference exists, or the order of steps (a deploy step can be approved while
  provision steps are not). It also accepts approved steps while prices are
  unknown and the ceiling is 0, and two deploy steps for one resource, of which
  only one is approved. The owner's review must check these.
- Value detection outside `secrets[]` recognises only known credential
  prefixes. A short value, or `token=` followed by a value in prose, is not
  found.
- An Access policy name may equal another resource name. Names of Access
  policies are not resources and are not checked for collisions.
- A price record is accepted if it exists under `docs/intelligence/prices/`.
  The checker does not read the price in it; the owner's review does.
- `revision` is an input. The schema checks only that it is 40 hexadecimal
  characters; the test checks that the committed plan names the pinned
  baseline. Nothing ties a revision to a commit that exists.

## Rollback

Revert the pull request. Nothing outside the repository changes: no resource,
setting, deployment or stored data was created.
