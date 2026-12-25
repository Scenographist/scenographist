# Queue processing, dead letters and replay (SCENO-INT-21, #601)

This page covers how an accepted batch moves from the outbox to processing:
how its message is sent once and processed once under at-least-once
delivery, where a message goes when processing fails, how the owner replays
it, and how the dead-letter queue is watched. Everything here runs locally,
on emulated bindings. Nothing is provisioned, deployed or sent to a real
queue.

**Files**

- Schema: `intelligence-worker/migrations/0003_queue_dlq.sql` and
  `0005_signed_replays.sql` (signed approvals)
- Approval check: `intelligence-worker/src/approvals.ts`; the owner's offline
  script: `scripts/intelligence/replay-approval.mjs`
- Code: `intelligence-worker/src/queue.ts`
- Wiring: `src/index.ts` (`runQueue`, `runDaily`, `runDlqMonitor`, and the dispatch after an accepted post in `fetch`)
- Tests: `intelligence-worker/test/queue.test.ts`
- Static check: `intelligence-worker/test/binding-check.ts` (`queueFindings`)
- Rollback: `intelligence-worker/rollback/0005_signed_replays.down.sql`, then
  `0003_queue_dlq.down.sql`

**Related issues.**

- #599: the ingestion API ([ingestion.md](ingestion.md)).
- #600: the batch state machine and the outbox ([metadata-outbox.md](metadata-outbox.md)).
- #602: verified objects and retention. It extends the processing step.
- #598: the resource plan, `queues[0]` and `deadLetterQueues[0]` ([resource-plan.md](resource-plan.md)).

## Resources

From the resource plan and the example config. Nothing here creates them.

| Binding | Resource | Use |
|---|---|---|
| `INTEL_QUEUE` | `sceno-intel-processing`, producer and consumer | The outbox is sent here; the Worker's `queue()` handler consumes it. Batch size 10, batch timeout 5 s, `max_retries = 3`. |
| (none) | `sceno-intel-processing-dlq` | `dead_letter_queue` of the consumer. 14-day retention, set when the queue is created. No consumer. |
| `INTEL_DLQ_METRICS` | `sceno-intel-dlq-metrics`, service binding | `metrics()` only: the one method the metrics-only Worker answers. |
| `INTEL_DLQ` (metrics-only Worker) | `sceno-intel-processing-dlq`, producer | `metrics()` only. The main Worker does not have this binding. |

`MAX_RETRIES = 3` in `queue.ts` is tested against the plan and the example
config. A message is delivered at most 4 times. Delivery 4 is the last.

## The message

The message is the outbox row's `payload` from #600, sent byte for byte:
`sceno.intelligence.outbox/v1`, topic `process-batch`, with `messageId`,
`batchId`, `kind`, `quarantineKey` and `recordCount`.

The consumer accepts a body only if all of these hold. `parseMessage` checks
them:

- It has exactly those seven keys.
- The contract and topic are the ones above.
- `batchId` is 64 lowercase hex characters.
- `kind` is one of the ingestion kinds and is not `kill-switch`.
- `messageId` is `process-batch:<batchId>:<kind>`.
- `quarantineKey` is `batches/<kind>/<batchId>.jsonl`.
- `recordCount` is a non-negative integer.

No part of the body is ever logged.

## Dispatch: outbox to queue

`dispatchOutbox(db, INTEL_QUEUE, { now, limit })` runs at two points:

- **After each accepted post.** `fetch` passes it to `ctx.waitUntil` when
  ingest answers 202, with a limit of 10. A failure there is logged and
  ignored; the outbox keeps the message.
- **In the daily run.** Up to 20 rounds of 100 messages each.

The order is **send first, record after**:

1. Nothing is sent while the kill switch is engaged
   (`skipped: 'kill-switch-engaged'`).
2. Up to `limit` messages (100 at most) are gathered, approved replays
   first, then undispatched outbox messages oldest first. They go out in one
   `sendBatch`.
3. Then, in one D1 batch:
   - each outbox message gets `dispatched_at` (set once) and `attempts + 1`;
   - its batch moves `validated -> queued`, only if it is still `validated`;
   - each replay approval gets `sent_at`.

A crash between steps 2 and 3 sends the same message again on the next run.
The consumer makes that harmless (see Deduplication). The reverse order
could record a send that never happened and lose the message.

If `sendBatch` throws, `attempts` of the outbox messages goes up by one and
nothing else changes. The next run sends them again.

## The consumer

`runQueue` → `consumeBatch` reads the kill switch once per message batch,
then settles every message exactly once with `ack()` or `retry()`.

### Deduplication

Deduplication is by state, not by remembering message ids. A message names
one batch (`messageId` is one per batch and kind). What the consumer does
depends on the batch's state in `batch_lifecycle`:

| State | Action |
|---|---|
| `processed` | Ack. A duplicate. |
| `dead-lettered` | Ack without processing. Only an owner approval brings a batch back, never a stray copy. |
| `validated` | The message arrived before the dispatcher recorded its send (out of order). The batch is moved to `queued`, then processed. The dispatcher's late record leaves the state alone. |
| `queued` | Process. On success the batch moves `queued -> processed`. If another delivery moved it first, the message is acked as a duplicate. |
| `rejected`, or no row | Poison (below). |

Every step is a compare-and-set on `(state, seq)` (`transitionBatch`,
`deadLetter`), so two deliveries of one message process it at most once.
D1 counts the rows a statement's triggers write in `meta.changes`, so a
step that moved a batch reports 2: the lifecycle row and its event. Before
the thirteenth review, both functions expected exactly 1. In workerd every
step that moved a batch threw after committing, so a batch was processed
only on a retry, and a dead letter was reported as not moved. Both now
read any positive count as moved. The emulation counts trigger writes as
D1 does (`total_changes()` before and after the statement), so the tests
catch this; it was found by running the Worker in workerd
(R13-D1-CHANGES-1).
Processing itself must be idempotent. In #601 it only reads.

### Processing

The step in #601 is `verifyQuarantined`. The quarantine object must exist,
and its bytes must still hash (SHA-256) to the batch id. #602 adds the move
to verified storage after this check, under the same rules.

### Failures

| Case | Settled as | D1 |
|---|---|---|
| Object missing (`object-missing`) or bytes changed (`digest-mismatch`) | Ack, at once | `queued -> dead-lettered`, plus a reason row |
| Transient (R2 error), deliveries 1–3 | `retry`, delay 30 s, 60 s, 120 s | nothing |
| Transient, delivery 4 | Ack | `queued -> dead-lettered`, `retries-exhausted` |
| D1 error (read or write) | `retry` with backoff; after delivery 4 the platform moves it to the dead-letter queue | nothing (each write is one transaction) |
| Poison: not a valid message, unknown batch, or a rejected batch | `retry`, no delay; the platform moves it to the dead-letter queue | nothing |
| Kill switch engaged or unreadable, every delivery | `retry`, delay 43,200 s (12 h, our choice; Queues accepts up to 24 h); after delivery 4 the platform moves it to the dead-letter queue | nothing: only the switch is read |

**D1 is the record of dead letters.** A dead-lettered batch is a lifecycle
state with one `batch_dead_letters` row giving the reason. It is acked, so
it does not sit in the dead-letter queue and expire there after 14 days.

The platform dead-letter queue holds only what could not be recorded:

- poison messages;
- messages whose every delivery failed to reach D1;
- messages delivered 4 times while the kill switch was engaged.

Its depth is therefore an anomaly signal. The daily status reports it.

### Kill switch

The kill switch disables the queue consumer (plan `killSwitch.disables`).
While it is engaged, or cannot be read, the consumer does nothing: it reads
no batch, writes nothing to D1 and processes nothing. It retries every
delivery after 12 hours, the last one included. A message arrives at about
T, T + 12 h, T + 24 h and T + 36 h. After the fourth delivery the platform
moves it to the dead-letter queue, and its batch stays `queued`.

A Worker cannot pause its own queue, so for an engagement longer than about
36 hours **the owner pauses delivery** of `sceno-intel-processing` when
engaging, and resumes it after release. Wrangler has
`wrangler queues pause-delivery <queue>` and `resume-delivery`; check the
exact command in the Wrangler documentation before relying on it. Paused
messages stay in the queue up to its retention (at most 14 days), and the
consumer processes them after release.

If delivery is not paused, messages reach the dead-letter queue after
T + 36 h. They are then recovered like any message there (see Owner-approved
replay): after release, the stuck-batch sweep records each batch as
`stuck-queued` once its message can no longer be in any queue, and the owner
approves its replay.

### Stuck batches

A batch can stay `queued` with no message left: every delivery failed to
reach D1, the message went to the dead-letter queue, or it expired. The
daily run dead-letters such a batch as `stuck-queued` once its message
cannot be in any queue any more:

```
STUCK_QUEUED_SECONDS = 14 days (maximum queue retention) + 1 day = 1,296,000 s
```

The bound is retention, not retries. A message whose delivery was paused,
or that waits in a backlog, is kept at most 14 days, so a live message is
never swept. A batch is swept only if all of these hold:

- it has been `queued` for longer than the bound;
- no replay of it was sent within the bound;
- no approved replay of its current dead letter is waiting to be sent (an
  earlier send failed, and the dispatcher still owes it). Only an approval
  for the dead letter just before the current `queued` event counts
  (`r.seq = l.seq - 1`), and only if it was sent within the bound, or is
  unsent and was signed within the bound plus its 7 days of validity (22
  days): its message may have been sent on the last day and the record lost.
  After that the sweep dead-letters the batch at a new `seq`, and the owner
  approves that one. An
  old approval that was never sent, because its batch moved on, does not
  keep a later stuck batch from being swept (second review of #674,
  finding 3).

The sweep runs before the dispatch in the daily run. It dead-letters at
most 1,000 batches a run, oldest first.

### Migration 0003 was edited after it merged

D1 refuses a `GLOB` pattern longer than 50 bytes. 0003 as first merged is
still accepted there, but every `INSERT` of an approval then fails. It was corrected in place. Wrangler records migrations by name
and never applies one again, so a database that already lists
`0003_queue_dlq.sql` does not get the correction. Before the first deploy, the
owner checks each intelligence database:

```sql
SELECT instr(sql, 'substr(approved_at, 1, 10) GLOB') > 0 AS corrected
FROM sqlite_master WHERE type = 'table' AND name = 'dlq_replays';
```

| Result | Meaning |
|---|---|
| No row | 0003 was never applied. Nothing to do. |
| `1` | The corrected version. Nothing to do. |
| `0` | The first version. Export `dlq_status`, `dlq_replays` and `batch_dead_letters`, follow "Rollback" below (skip the 0005 script if 0005 is not in `d1_migrations`), then apply the migrations again. |

## Owner-approved replay

Replay of a dead letter needs the owner (authority rule R-14,
human-interactive). The owner signs each approval (owner decision of
2026-12-22). The Worker can write the approvals table, so a row alone proves
nothing; it verifies the signature before it replays.

**No key is set yet.** `OWNER_APPROVAL_PUBLIC_KEY` in
`intelligence-worker/src/approvals.ts` is `null`, so every replay is refused
until the owner sets one.

### Set the key (once)

1. On the owner's own computer, create the key in a folder outside the
   repository:

   ```bash
   node scripts/intelligence/replay-approval.mjs keygen --key ~/sceno-replay-owner.pem
   ```

   It asks for a passphrase of at least 20 characters, writes the private key encrypted (AES-256, file
   mode 0600) and prints the public key. Keep the file offline and backed up.
   Use a long random passphrase: the file's key derivation (PBKDF2, 2,048
   rounds, fixed by `node:crypto`) slows a guesser very little.
2. In a reviewed pull request, set `OWNER_APPROVAL_PUBLIC_KEY` to the public
   key and update `APPROVALS_SHA256` in `test/binding-check.ts`. The tests
   that expect no key (`queue.test.ts`, `replay-approval.test.mjs`) change
   with it. The key is not a secret.
3. Deploy the Worker.

To change the key, repeat the steps. Approvals signed with the old key and not
yet sent are then refused; sign them again with `--correct`.

### Approve a replay

1. Read the dead letter in the D1 console, after an interactive sign-in:

   ```sql
   SELECT l.batch_id, l.kind, l.seq, d.reason_code
   FROM batch_lifecycle l
   LEFT JOIN batch_dead_letters d ON d.batch_id = l.batch_id AND d.kind = l.kind AND d.seq = l.seq
   WHERE l.state = 'dead-lettered';
   ```

2. Sign the approval offline:

   ```bash
   node scripts/intelligence/replay-approval.mjs sign --key ~/sceno-replay-owner.pem --batch <batch id> --kind <kind> --seq <seq> --reason 'object restored'
   ```

   It shows what will be approved, signs only after `approve` is typed, and
   prints one `INSERT` statement. It refuses to run without a terminal, with a
   key other than the one the Worker pins, or while none is pinned.
3. Run the statement in the D1 console.

If the Worker refuses the approval, sign again with `--correct`. It prints an
`UPDATE` that replaces the time, reason and signature of the unsent approval.

### What is signed

Ed25519 over the UTF-8 text of this JSON array, without spaces:

```json
["sceno.intelligence.dlq-replay-approval/v2", "sceno-intel-metadata", "<batch id>", "<kind>", <seq>, "<approved_at>", "<reason>"]
```

The first item names the purpose, so a signature made for anything else does
not count. The second names the database (`APPROVAL_DATABASE`). It is a
constant in the reviewed source, not read from Cloudflare: two deployments of
the same source would accept the same approval, so a second environment needs
its own value. The Worker accepts an approval for 7 days from `approved_at`,
and at most 5 minutes before it. A signature that was replaced by a correction
is still a valid signature for those 7 days: whoever can write the table could
put the old values back until then. `seq` names one dead letter of one batch, so an approval cannot be
used for another. A test compares the script's text with the Worker's.

### What the table refuses

The table refuses:

- a new approval with no signature, or one that is not 86 base64url
  characters. SQLite cannot check more than the form;
- an approval that is not `approved_by = 'owner'`;
- an `approved_at` that is not an ISO 8601 UTC time: `YYYY-MM-DDTHH:MM:SSZ`,
  or the same with 1 to 9 fractional digits, and a real calendar date and
  time (SQLite's `strftime` must give back the same first 19 characters, so
  February 30 is refused);
- an empty reason, or one longer than 200 characters;
- an approval whose batch is not dead-lettered at exactly that `seq`. An
  approval cannot be reused for a later dead letter of the same batch;
- a second approval for the same dead letter, `INSERT OR REPLACE` included;
- any update of an approval once `sent_at` is set. Before that, only two
  updates are allowed: a correction (`approved_at`, `reason`, `signature`),
  or setting `sent_at` on a signed approval, alone;
- any delete.

The step `dead-lettered -> queued` itself is refused by a trigger on
`batch_lifecycle` unless an approval row names exactly that dead letter.

### What the Worker checks

Before a batch moves or a message is sent, `dispatchOutbox` verifies the
signature with the pinned key. This covers a batch that is already `queued`
and waits for a second send. An approval that fails is skipped: nothing
moves, and the row stays for the owner to correct. Each run logs one
`replay-approvals-refused` line with the number refused and the oldest one's
id, kind, seq and reason:

| `reason` | Meaning |
|---|---|
| `no-approval-key` | No key is pinned. |
| `unsigned` | The row is older than migration 0005 and has no signature. |
| `bad-signature` | Not signed by the pinned key over exactly these values. |
| `expired` | Signed more than 7 days ago. Sign again with `--correct`. If the sweep has dead-lettered the batch since, approve its new `seq` instead: correcting the old row does nothing. |
| `not-yet-valid` | Dated more than 5 minutes ahead. Check the signing computer's clock. |

Refused approvals do not hold back valid ones: one run reads up to 1,000
approvals (`MAX_APPROVALS_READ`), oldest first, until it has enough valid
ones. With 1,000 refused ones ahead, newer approvals wait until the owner
corrects them.

### What still rests on review

A forged row no longer replays anything. Code that skips the check still
could: the Worker holds the queue producer and writes the lifecycle table.
So the static check stays:

- `approvals.ts`, with the key and the check, is pinned by digest
  (`APPROVALS_SHA256`);
- `checkApproval` may only be declared in `approvals.ts`, and only tests may
  pass another key;
- the table's name keeps the rule below.


In `src/`, the table's name may appear only
inside three reviewed statements in `queue.ts`, each pinned word for word
in `binding-check.ts`:

- read the current approvals;
- set `sent_at` once;
- the sweep's guard.

Any other mention fails the check: quoted, bracketed, schema-qualified,
or inside a changed statement. The check also decodes every string and
template literal in `src/` and refuses the name in the decoded text, so
escapes such as `\x72eplays` or `\u0072eplays` do not hide it, and refuses it
as an identifier or in a regular expression (which reach a string through
`.name`, `Object.keys` or `.source`). This is best effort: a name assembled at run time from pieces (`'dlq_re' + 'plays'`,
`['dlq_re', 'plays'].join('')`) is not seen.

### How the replay is sent

The next dispatch, after a post or in the daily run, sends the replay:

1. The batch moves `dead-lettered -> queued`.
2. The same outbox message is sent again. Deduplication still holds, because
   the batch is in `queued`.
3. `sent_at` is set.

If the send fails, the batch stays `queued` at `seq + 1`, and the next run
sends it, for as long as the approval is valid.

The batch moves once and `sent_at` is set once, but the message itself can be
sent more than once: by two dispatches that overlap, or after a crash between
steps 2 and 3. The consumer then processes it once, as for any message. Each
overlapping run counts it in its own `replayed` number. If an owner signs again
and a dispatch sends in the moment between the sweep's read and its write, the
batch can still be dead-lettered under that message; approve its new `seq`. If the batch is
processed before a crashed run could set `sent_at`, the approval stays without
one, so `sent_at IS NULL` does not prove that nothing was sent; the batch's
events do.

An approval whose batch has moved on is never read: the query selects only
approvals for a batch dead-lettered at the approved `seq`, or queued at
`seq + 1`. A batch moves on when it is processed, or dead-lettered again,
after the approval. Such an approval stays unsent, and older stale rows
cannot starve newer approvals.

Messages in the platform dead-letter queue have no consumer. To recover one,
the owner first fixes the cause (poison, D1 unreachable, or a kill-switch
engagement without paused delivery). Then:

- if its batch is `queued`, the stuck-batch sweep dead-letters it once the
  bound has passed, and the owner approves its replay as above;
- if the message is invalid, there is nothing to replay; the depth and age
  in `dlq_status` show it until it expires.

## Dead-letter queue status

The dead-letter check (`runDlqMonitor`, its own cron `17 3 * * *`) reads
`INTEL_DLQ_METRICS.metrics()` and writes the single `dlq_status` row. It
runs while the kill switch is engaged (see "Dead-letter check" below):

| Column | Meaning |
|---|---|
| `backlog_count`, `backlog_bytes` | Messages and bytes in the dead-letter queue. A negative or non-integer value is stored as 0. |
| `oldest_message_at`, `oldest_message_age_seconds` | The oldest message, or both NULL when the queue is empty or the timestamp is not a date |
| `dead_lettered_batches` | Batches in state `dead-lettered` in D1 |
| `recorded_at` | When the row was written |
| `alerted_on` | UTC day of the last expiry alert |

The expiry alert:

- **When it fires.** The oldest message is older than 10 days
  (`expiryWarningDays`), and the day's alert can still be claimed.
- **What it sends.** One owner alert, `dlq-expiry-warning`, with codes and
  counts only: `backlogCount` and `oldestMessageAgeDays`.
- **Once a day, exactly.** The run claims the UTC day before sending: a
  conditional UPDATE sets `alerted_on` only if it still holds the value just
  read, so of two runs on one day only one sends. If the send fails, or the
  alert is not configured, the claim is given back and the step fails, so
  the next run tries again.
- **Only forward.** A delayed run never moves the status back: the row
  keeps a later `recorded_at`. A run for a day at or before `alerted_on`,
  or older than the stored observation, claims nothing. So January 15, 14,
  15 sends one alert, not three (CODEX-01 review of #679).
- **Headers.** The raw message carries `Message-ID` (a random UUID at the
  sender's domain) and `Date`. The send_email binding refuses a raw
  message without `Message-ID` (`E_FIELD_MISSING`), so without it every
  alert failed: the daily check failed each day once the warning was due, and
  the kill-switch alert stayed pending (fourteenth review,
  R14-ALERT-MSGID-1). `test/workerd.test.ts` sends the kill-switch alert
  through Miniflare's own send_email binding, and a control without the
  header shows the alert left pending.

### The metrics-only Worker

Every queue binding can send: Cloudflare documents no metrics-only one. So
the main Worker holds no binding on the dead-letter queue at all (owner
decision of 2026-12-22 on #601). A second Worker,
`intelligence-worker/dlq-metrics/index.ts` (`sceno-intel-dlq-metrics`, plan
`metricsWorker`), alone holds the producer binding, `INTEL_DLQ`:

- **What it offers.** One RPC method, `metrics()`, returning `backlogCount`,
  `backlogBytes` and `oldestMessageTimestamp`, and nothing else the queue
  reports. It has no `fetch`, `scheduled` or `queue` handler, no other
  binding, no route and no public URL.
- **What the main Worker holds.** `INTEL_DLQ_METRICS` is a service binding to
  it. In workerd, `send`, `sendBatch`, `env` and `ctx` through that binding
  are all refused ("does not implement the method"), and `fetch` fails. The
  same test sends through a direct producer binding, as the control.
- **How it is guarded.** `METRICS_WORKER_SHA256` pins the whole file, as
  `INDEX_SHA256` pins the main entry. It must be the only code in its
  directory, import only `cloudflare:workers`, and never be imported or named
  by `src/`.
- **Kill switch.** It does not read the switch. Its one caller is the exempt
  dead-letter check, and it changes nothing.
- **Failure.** If the queue or the Worker fails, the call fails, so the
  dead-letter check fails and is recorded. An unreachable queue is never
  reported as empty.
- **Deployment order.** It is deployed first, because the main Worker's
  service binding names it. To roll back, deploy the main Worker without the
  binding before removing it.

This also closes R5-PROTO-1: a hook on a method that `INTEL_QUEUE` shares
with another queue binding cannot reach the dead-letter queue, because no
such binding exists in the main Worker's isolate.

### The metrics-only binding

The static rules on `INTEL_DLQ_METRICS` predate that Worker and stay as a
second layer. They keep the main Worker's use to the one call. Five layers:

1. **Type.** `DlqMetricsBinding` is a brand with no methods, like
   `KeysBinding`. tsc refuses `send`, `sendBatch` and even `metrics()` on
   it; `@ts-expect-error` lines in `queue.test.ts` keep that true. Only
   `readDlqMetrics` accepts it, and it calls `metrics()` through
   `DlqMetricsReader`, an interface named nowhere else.
2. **Where it is named.** The static check allows `INTEL_DLQ_METRICS` only as
   `INTEL_DLQ_METRICS: DlqMetricsBinding;` and
   `readDlqMetrics(env.INTEL_DLQ_METRICS)` in `index.ts`.
   `DlqMetricsBinding` and `DlqMetricsReader` appear only in their listed
   places, and `readDlqMetrics` must be exactly
   `return (binding as unknown as DlqMetricsReader).metrics();`.
3. **No reaching around the names.** The check refuses these identifiers
   anywhere in `src/`: `arguments`, `Reflect`, `globalThis`, `self`,
   `window`, `global`, `eval`,
   `Function`, `Proxy` and `structuredClone`. The module `cloudflare:workers`,
   which exposes `env` without a parameter, is refused by the import pin
   below, like every module not reviewed. It also refuses the `any` type and escaped identifiers (#599),
   any `@ts-` text in any letter case (tsc honours `@ts-nocheck` however it
   is written, ninth review, R9-TSDIR-1), so the type check stays a second
   layer; the scan also refuses the text in a comment or string, which fails
   closed, and every `declare` except a `unique symbol` brand
   and the module typings in `shared.d.ts` (eighth review, R8-AMBIENT-1).
   Reflective names (`getPrototypeOf`, `getOwnPropertyNames`,
   `defineProperty`, `values`, `__lookupGetter__` and the rest) and the
   members `constructor`, `prototype` and `__proto__` are refused anywhere:
   as identifiers, property or destructuring names, or strings. `Object` is
   used only as `Object.keys`, `Object.hasOwn` or `Object.freeze`. `this`
   appears only in the body or parameters of a class method, accessor or
   constructor, or in a field initializer or static block. An arrow function
   keeps the `this` around it, so `[1].map(() => this.x)` in a method and
   `f = () => this.x` as a field are allowed. A method's computed name runs
   outside the class, so its `this` is refused, and decorators are refused
   in `src/` (seventh review, R7-THIS-1). The `producer` that
   `dispatchOutbox` holds is used only as its parameter and read as
   `producer.<member>` (fifth and sixth reviews, R5-PROTO-1, R6-PROTO-1,
   R6-THIS-1, R6-PROD-1).
   The default export of `index.ts` is pinned: exactly `scheduled`, `queue`
   and `fetch`, each with its reviewed parameter list, so a handler cannot
   take the bindings under another name. The functions the bindings are
   passed to (`registryFor`, `depsFor`, `alertOwner`, `runDaily`,
   `runDlqMonitor`, `runQueue`) may be declared only as functions of `index.ts` whose
   parameter is written `env: Env`: never as a variable, parameter or
   import, and never in another file. So the `env` rules apply one call down as well (third
   review, R3-BIND-1). The calls allowed to pass `env` are derived from the
   same table, so adding a callee pins its declaration too (fourth review,
   R4-SYNC-1). Since the sixth review (R6-UNI-1) the `env` and `Env` rules
   run on the syntax tree, not on text: every `env` is a parameter, a static
   read `env.NAME` (`env.INTEL_KEYS` only as `readOnlyD1`'s argument), or
   the argument at its listed position of a call whose callee is exactly a
   listed name. A name that merely ends in one (`érunDaily`) fails, and
   `Env` types only a parameter named exactly `env`. `env.NAME` is only read:
   never assigned, incremented, deleted, destructured into, called,
   constructed or used as a template tag as a whole, so no method can be
   installed on `env` and called with `env` as its `this`. The `Env`
   interface is declared once, with exactly the reviewed members, so a new
   member is a new binding to review (ninth review, R9-ENVTHIS-1). A listed
   caller may not take a `this` parameter, which is erased at run time and
   would shift the pinned position (tenth review, R10-THISPARAM-1).
   Built-in globals (`JSON`, `Array`, `Promise`, `fetch`, `crypto`,
   `console` and the rest of the isolate's globals) are only read through a
   member, called, constructed, or named as a type, an `instanceof` target
   or an `extends` base: never written, deleted, aliased, passed or
   shadowed. workerd's D1 wrapper runs in the same isolate and builds each
   request with `JSON.stringify`, so a replaced `JSON.stringify` could
   rewrite the SQL `readOnlyD1` checked (eleventh review, R11-JSONHOOK-1).
   A member chain of a built-in is used only by a direct call, as an
   operand, a test or a key, or when it is a primitive constant
   (`Number.NaN`, `Math.PI`): never held in a variable, passed as an
   argument, returned, or put in an array or object, where its members
   could be written under another name (twelfth review, R12-ALIAS-1). So
   `xs.map(String)` and `xs.filter(Boolean)` are refused in `src/`; write
   `xs.map((x) => String(x))`. A destructuring target inside parentheses or
   a type assertion counts as a write (R12-ASSERT-DESTRUCT-1).
   Every module the Worker bundles runs in the same isolate, so `src/`
   imports only its own `./<name>.ts` files and, exactly as written, the
   three shared `scripts/intelligence/*.mjs` modules and the authority
   matrix. No `node:` or package import, no `require`, no import-equals, and
   no dynamic import but the one pinned `import('cloudflare:email' as
   string)` in `index.ts`. A test walks the static import graph from
   `src/` (today `bounded-input`, `redact`, `schemas`, `manifest` and
   `json-schema`) and holds each module to the isolate rules: no built-in
   written, deleted, held or shadowed (`.map(Number)` is the one allowed
   pass), no prototype written or held, no global object, `eval`,
   `Function` or `Proxy`, no prototype setter or `defineProperties`,
   `defineProperty` and `assign` only onto a plain name, `Reflect` only as
   `Reflect.ownKeys(…)` and `Reflect.getOwnPropertyDescriptor(…)`, and
   imports only of sibling `.mjs` files and seven listed `node:` modules
   (twelfth review, R12-UNSCANNED-1, R12-IMPORT-1). These modules are
   shared with the offline scripts and other sessions edit them, so they
   are not held to the whole `src/` rule set: they walk JSON with
   `Object.entries`, for example. A change to them that breaks a rule
   fails this test and needs the same review. A `node:` module is imported
   only by name, from a fixed list per module: no default, namespace or
   renamed import, and no `webcrypto`, whose `subtle` is the global
   `crypto.subtle`. Members of an imported binding are never written or
   deleted, by name or through parentheses (resolved by scope, so a local of
   the same name is not the import). A span of a tagged template counts as
   held, because the tag receives it unchanged, and `.map(Number)` is
   accepted only on an evidently array receiver (thirteenth review,
   R13-GRAPH-NODEALIAS-1, R13-TAG-SPAN-1, R13-ARRAYCB-1).
4. **The built-ins are frozen at run time** (thirteenth review,
   R13-GRAPH-PROTO-1). The static rules see only the forms they know: a
   shared module could still reach a built-in prototype through
   `Object.getPrototypeOf`, which `json-schema.mjs` uses legitimately, and
   replace `WeakMap.prototype.get`. `readOnlyD1` then hands that hook the
   raw `INTEL_KEYS` binding, which was shown in workerd (a hook inserted an
   active reviewer key). So `index.ts`'s first statement is
   `import './lockdown.ts';`, and `lockdown.ts` imports nothing. ES module
   order then runs it before every other module of the Worker, the shared
   ones included. In workerd it freezes every built-in reachable from the
   global object and the hidden intrinsics (iterator, generator and typed
   array prototypes, `crypto.subtle`), with their prototypes, property
   values and accessors. It also makes each global binding non-writable.
   On a frozen prototype each writable member becomes an accessor whose
   setter writes to the instance and refuses the prototype, so code such as
   `this.name = 'X'` in an Error subclass keeps working. Nothing else
   changes for ordinary code, and a write to a built-in throws: at load,
   that stops the Worker from starting. `lockdown.ts` must use reflection,
   so it is pinned by SHA-256 in `binding-check.ts` instead of scanned.
   `test/workerd.test.ts` runs the bundle in workerd (Miniflare, local):
   - all 17 hooks of the review are refused;
   - the review's proof, injected into `redact.mjs` of the real graph,
     stops the Worker from starting;
   - without the lockdown, the same proof writes a key (the control);
   - under the lockdown, a signed ingest, the queue consumer and the daily
     cron work.
   Left out: nodejs_compat's `process` and what only it reaches.
   `process.env` cannot be frozen, and `node:events` gives
   `EventEmitter.prototype` writable, non-configurable members that no
   accessor can replace, so freezing them breaks every emitter. No binding
   passes through either. `node:` module objects such as `node:util`'s
   `types` are not globals and are not frozen either. The static rules
   refuse writes through their imported names, but not through an alias
   (`const t = types; t.isProxy = f`).
   This is a backstop: the structural fix is to bind `INTEL_KEYS` only to a
   separate Worker that runs the one registry query itself, an owner
   decision. The functions that receive a binding, `readOnlyD1`
   (`stores.ts`), `readDlqMetrics` and `dispatchOutbox` (`queue.ts`), are
   declared only at the top level of their home file and imported only from
   it under their own name, so a local function cannot shadow them (fourth
   review, R4-SHADOW-1). A named function or class expression counts as a
   declaration (`function readDlqMetrics(b) { ... }` used as a value binds
   the name inside itself), so it is refused like any other local
   declaration (seventh review, R7-FNEXPR-1). Since the eighth review
   (R8-AMBIENT-1, R8-REASSIGN-1), each of these names and the listed callers
   may be only declared as a top-level function of its home file, imported,
   called, or named in a `typeof` type: never assigned, incremented,
   destructured into, put in an object, or declared any other way.
5. **Where any send appears.** `send` and `sendBatch` may appear only in
   their four listed places:
   - the `sendBatch` in `dispatchOutbox` and its `QueueProducer` declaration;
   - the owner alert's `send` and its declaration.

   Anything else matching `send` in any `src/` file fails, strings included.
6. **No other entrypoint.** workerd also serves the main module's named
   exports, so a plain object with a `fetch` method would receive the
   bindings under any name. `index.ts` exports only types, functions
   (overload signatures included) and `const`s that are plain literals
   (string, number, negative number, `true`, `false`): no object, array,
   class, `let`, export list or re-export. An exported function is only ever called, never aliased or
   given a property, and no other file imports `index.ts` (third review,
   R3-RT-1).

`INTEL_QUEUE` is likewise named only in its `Env` field and the two
`dispatchOutbox(env.INTEL_DB, env.INTEL_QUEUE, {` calls. `dispatchOutbox`
itself is named only by its declaration in `queue.ts` and, in `index.ts`, by
its import and those two calls, so it never receives another producer
(R7-FNEXPR-1). The count is of identifiers, so a string or comment that
mentions it does not count (R8-COUNT-FP-1).

**What the check cannot see.** It is lexical, like the #599 check for
`INTEL_KEYS`, and name-based. A binding reached through a module not listed
here, or a name assembled at run time, is for review. The
tests run the check on the real sources and on these bypasses:

- a send on the binding;
- an alias of the binding;
- a cast;
- a changed `readDlqMetrics`;
- `Reflect.get(arguments[1], 'INTE' + 'L_DLQ_METRICS')` (from the review);
- `globalThis`, `new Function`;
- a string `'send'`;
- a renamed handler parameter walked with `Object.values` (from the second
  review), `Object.entries`, `structuredClone`, `cloudflare:workers`, and a
  changed default export;
- from the third review: a listed caller taking the bindings as
  `b: Parameters<typeof runDaily>[1]` or `b: object`, or redeclared,
  shadowed or declared in another file; a named `side = { fetch }` export, a
  class, an export list, a re-export, a property set on an exported
  function, and an import of `index.ts`; one plain probe per banned
  `Object` member;
- approval writes, quoted, bracketed, schema-qualified, split, escaped or
  in a template.

## Daily run

`runDaily` is the scheduled entry. It hands cron `17 3 * * *` to
`runDlqMonitor` before reading the kill switch. For cron `23 3 * * *`:

1. Reads the kill switch. While it is engaged, the run stops: no dispatch,
   no sweep. This follows the plan (`stopsWhenKillSwitchEngaged: true`).
2. Deletes expired nonces and reconciles (#600).
3. Runs the stuck-batch sweep.
4. Dispatches the outbox and approved replays.

A failed step is logged as `daily-step-failed` and does not stop the later
steps. The run then throws, so the platform records a failure.

## Dead-letter check

`runDlqMonitor`, cron `17 3 * * *` (#676 split it from the daily run):

- **It does not read the kill switch.** The owner exempted it on #598
  (plan `killSwitch.exemptCrons`, `stopsWhenKillSwitchEngaged: false`),
  because messages already in the dead-letter queue keep ageing towards the
  14-day retention whatever the switch says.
- **It does only what the exemption allows:** `metrics()`
  (`dlq-metrics-read`), the `dlq_status` row (`dlq-status-write`, which also
  counts the dead-lettered batches in D1), and the expiry alert
  (`owner-alert-dlq-near-expiry`). No dispatch, no sweep, no reconcile.
- **A failure fails the run**, logged as `daily-step-failed` with step
  `dlq-status`, so the platform records it and the next day tries again.
- **Only from its pinned site.** The static check allows `runDlqMonitor` to
  be called only as `runDaily`'s first statement (`DLQ_HANDOFF`), `runDaily`
  only from the `scheduled` handler and `runQueue` only from the `queue`
  handler (`ENTRY_CALLS`). So no request and no consumer batch can run the
  check that skips the kill switch (review of #679, B1). Their parameter
  lists are pinned exactly (`ENTRY_PARAMS`): a default-parameter
  initializer would run before the handoff and the kill-switch read, and a
  parameter could shadow a name the handoff uses (B1-DEFAULT-PARAM).
- **Their bodies are pinned too.** `ENTRY_BODY_SHA256` holds the SHA-256 of
  each of the three functions, as printed without comments with whitespace
  collapsed, like `lockdown.ts`. The behaviour tests run at fixed times, so a
  statement that acts only at the real cron hour (before the kill-switch
  read, or in the exempt check) would pass them; the digest refuses a
  change to their text (third review of #679, B1-BODY-PRE-KILLSWITCH). A
  change to these functions needs a new digest, which a reviewer sees in
  the diff.
- **And what they reach.** The digest covers only the functions' own text,
  so a name they use could still be rebound: S01's mutant imported
  `readKillSwitch` under an alias and declared a local `readKillSwitch`
  that reports the switch released at 03:23, with every body unchanged.
  `entryClosure` follows every name the three functions use, through the
  top-level declarations they reach. Each name must be an inner
  declaration, a global, a type, an unaliased import or a top-level
  declaration. `ENTRY_CLOSURE` pins the imports (name and module) and the
  SHA-256 of each top-level declaration reached, the same way. Aliased
  imports and merged or multi-name declarations in the closure are
  refused. A changed constant (`STUCK_SWEEP_LIMIT`), a name moved to
  another module, or a shadowing local all fail (fourth review of #679,
  PIN-FREE-ID-1). Shorthand properties (`{ hook }`) are followed like
  `{ hook: hook }` (PIN-SHORTHAND-1).
- **And the whole entry module.** Pinning the functions and what they reach
  still left the rest of `index.ts` free. A top-level statement could give
  `config.kinds` its own `includes`, which the consumer calls before it
  checks the kill switch. The unpinned `fetch` body could also keep the D1
  binding for later (fifth review of #679, PIN-MUT-CONFIG-1 and -2). Two
  fixes:
  - `INDEX_SHA256` pins all of `index.ts`, by SHA-256 of its text without
    comments, whitespace collapsed. Every change to the entry module needs
    a new digest, which a reviewer sees.
  - `config` and everything in it is frozen (`deepFrozen`). Under the
    lockdown, a frozen array also refuses an own `includes`: S01's line
    now throws when the module loads, in Node and in workerd.
  A test checks at run time that `config` and its nested objects are
  frozen, and that assigning to them throws (sixth review, FREEZE-PROBE-1).
  Bundler annotations (`@__PURE__`, `@__NO_SIDE_EFFECTS__` and the like)
  are refused in `src/` and in the bundled modules. They live in comments,
  which the digests drop, yet a minified build acts on them: one could
  remove the freeze (PIN-PURE-1). Only `index.ts` may import the authority
  matrix that `config` is built from. The other rules still run on `index.ts`. The tests run their
  probes with the digest off, so each rule is shown to catch its mutant
  without it.
- **Scope.** These pins cover `index.ts` only. The imported functions are
  pinned by module name, and their behaviour is covered by their own tests
  and by the binding rules for each module, not by these digests.
- Tests:
  - `queue.test.ts` runs it with the switch engaged and released, with a
    stuck queued batch, an undispatched outbox row, an expired nonce and an
    orphan object waiting. Every table but `dlq_status` and every
    quarantine object are unchanged, and nothing is sent. The scheduled
    entry, called with no options, with the switch engaged, changes
    nothing either. A daily run at the same time changes all four (the
    control).
  - `workerd.test.ts` runs it in workerd under the lockdown, after a
    reviewer engages the switch, with a deferred queued batch, an expired
    nonce and an orphan object waiting. Every table but `dlq_status` and
    every quarantine object (key, etag, size, upload time, metadata) are
    unchanged, no message reaches the consumer
    and no email is sent. The released daily run is the control.

## Limitations

- **A long engagement without paused delivery.** Its messages go to the
  dead-letter queue after about 36 hours, and each batch then needs the
  stuck-batch sweep (after 15 days) and an owner approval. Pausing delivery
  is the owner's step; the Worker cannot do it.
- **The platform's own retries.** A message settled with `retry()` on its
  last delivery goes to the dead-letter queue. That is the Queues behaviour
  documented for `max_retries`, and it is not checked against a live queue
  here.
- **The metrics-only Worker can send.** Its binding is still a queue
  producer; Cloudflare offers nothing narrower. What stands in the way is that
  it is one pinned file, with no input from a request or a message. The
  main Worker cannot send through it.
- **The main Worker's own access is not proved in an account.** The
  isolation is tested in local workerd. Whoever deploys the stack must still
  give the main Worker no queue binding on the dead-letter queue; the plan
  checker checks the example files, not an account.
- **A signature does not bind Worker code.** It stops a forged approval row,
  not a changed Worker that skips the check. The digest pin, the static check
  and code review cover that.
- **The owner's key is only as safe as its file and passphrase.** Whoever has
  both, and write access to `INTEL_DB`, can approve replays. A replay sends the
  same stored message again; it cannot add or change evidence.
- **Live behaviour not exercised.**
  - The emulation does not reproduce the batching, the visibility timeouts
    or the delay limits of a real queue.
  - The 24-hour (86,400 s) maximum delay and the 14-day maximum retention
    come from the Queues documentation and have not been measured. The
    local queue always reports a backlog of 0.
  - Nothing has been run against a real queue.
- **The Worker does not yet load in workerd as bundled.** `schemas.mjs`
  reads its schema files with `node:fs` when a batch is validated, and
  `json-schema.mjs` resolves `import.meta.url` at load. workerd has neither
  the repository's files nor a module URL for a bundle.
  `test/workerd.test.ts` serves the schema files from a map and defines
  `import.meta.url`, as a harness. Before a deploy the bundle needs the
  same: embedded schemas and no load-time file path. That touches the
  shared modules, so it is left to their owners and the owner (found while
  running the review's proof, thirteenth review).
- **One process step.** Processing here is a read-only check. #602 must keep
  its additions idempotent, because a batch can be processed again after a
  crash between processing and the `queued -> processed` write.

## Rollback

1. Roll the Worker back to the #600 version, and remove the queue consumer
   or pause its delivery. Otherwise every delivery fails on the missing
   tables and is retried into the dead-letter queue.
2. Export `batch_dead_letters`, `dlq_replays` and `dlq_status` if their rows
   are needed.
3. Roll back 0005 first: run
   `intelligence-worker/rollback/0005_signed_replays.down.sql`, then
   `DELETE FROM d1_migrations WHERE name = '0005_signed_replays.sql';`. The
   0003 script stops before dropping anything while 0005 is applied. On its
   own, this step returns to unsigned approvals: an older Worker replays any
   unsent row, including those this one refused, so check them first.
4. Run `intelligence-worker/rollback/0003_queue_dlq.down.sql`. It drops the
   trigger 0003 puts on `batch_lifecycle` (the approval rule), then the
   three 0003 tables with their indexes and triggers. The 0001 and 0002
   tables and rows are kept: a dead-lettered batch stays dead-lettered, and
   its events stay.
5. Remove the migration's entry:
   `DELETE FROM d1_migrations WHERE name = '0003_queue_dlq.sql';`

The 0002 rollback refuses to run until this is done.

The test applies every migration and writes a dead letter, an approval and
a status row. It then runs the down script and compares the whole
`sqlite_master` to 0001–0002 alone. It then applies 0003 again.

## Tests

```bash
npm run test:intelligence-worker
```

```bash
npx tsc -p tsconfig.intelligence-worker.json
```

`test/workerd.test.ts` starts workerd through Miniflare, a dependency of
wrangler, several times. It uses local D1, R2, queue and
send_email emulation only: no network, account or provider. The emulated
send_email binding writes the message to a local `.eml` file; nothing is
sent.

Mutation checks removed or weakened 233 guards one at a time, and at least
one test failed each time:

- **The consumer:**
  - the seq guard of `deadLetter`;
  - the kill-switch wait and its fail-closed default;
  - each `parseMessage` rule: exact keys, kind, `messageId`, `quarantineKey`;
  - the rejected-batch and dead-lettered checks;
  - the last-delivery bound and the retries-exhausted dead letter;
  - the digest check.
- **Dispatch and replay:**
  - the dispatcher's kill-switch stop;
  - the queued-replay resend;
  - the `attempts` bump on a failed send;
  - the `validated -> queued` record;
  - the stuck bound (retention, not retries).
- **The expiry alert:**
  - the 10-day boundary;
  - the claim's conditional UPDATE, its same-day refusal, and the release;
  - the metric sanitising.
- **The migration:**
  - the approval's seq match, `sent_at` once, and the insert-time NULL
    `sent_at`;
  - the owner CHECK and each clause of the `approved_at` CHECK (pattern,
    length and digit-only fraction, calendar round trip);
  - the dead letter's event-state match;
  - the owner alert's `Message-ID` and `Date` headers;
  - the D1 change counts of `transitionBatch` and `deadLetter` (trigger
    writes counted), and the emulation's `total_changes()` count;
  - the approval rule on `dead-lettered -> queued`.
- **The static check:**
  - the ban on reaching around names and the `Object` reflection ban (the
    `cloudflare:workers` ban is now part of the import pin);
  - the default-export pin;
  - the declarations of the listed callers (name, file, `env: Env`, each
    kind of declaration);
  - the export rules: export lists, the literal-constant rule, call-only use
    of exported functions, no import of `index.ts`;
  - each banned `Object` member on its own;
  - the home-file rules (declaration place, import source, no alias) and the
    identifier and regular-expression scan for the approvals table;
  - the syntax-tree `env` and `Env` rules (exact callee, position,
    `readOnlyD1` for keys, upper-case reads), the reflective-name, prototype,
    `Object`, `this`, decorator and `producer` rules, function-expression
    shadowing and the `dispatchOutbox` count, the call-only rule for listed
    names, the `declare`, `@ts-` directive and global-object bans, the
    read-only `env.NAME` rule and the `Env` interface pin, the `this`
    parameter ban, the read-only statement wrapper of `readOnlyD1`, the
    built-in global rule and its alias rule, and the destructuring climb
    through parentheses and assertions;
  - the import pins of `src/` (sibling pattern, outside list, the pinned
    dynamic import, `require` and import-equals) and each rule for the
    bundled modules (imports, escapes, global objects, `Reflect`, prototype
    setters, `defineProperty` targets, built-ins and the `.map(Number)`
    pass, prototype writes and holds), and the graph walk itself;
  - the round-13 rules: the `lockdown.ts` digest pin and the first import
    of `index.ts`, the named node-import pins and the writes through them,
    the tag and template-span alias rule, and the callback receiver rule;
  - the decoded-literal scan;
  - the stuck sweep's seq guard;
  - the approvals-name rule;
  - the `DlqMetricsReader` and `readDlqMetrics` rules;
  - the send rule.

None survived.
