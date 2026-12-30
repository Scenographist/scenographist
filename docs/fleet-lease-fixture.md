# Local fleet lease and recovery fixture

The local Worker accepts authenticated fixture nodes for claim, renew and complete. Assignments contain the admitted manifest digest, runtime and recipe digests, a request ID, slot, attempt number and deadline. The status of the admitted fixture row is authoritative. A lease-only job completes with a digest receipt. A render job also moves its bytes, as described below. Fixture completion never creates a released asset, a provider request or a billing event.

Claim checks the current credential and heartbeat, dispatch and drain policy, VRAM, exact runtime/recipe digests and tenant binding. Work requesting several slots remains queued; the first fixture allows one slot and one active attempt per node. The oldest compatible job is picked first. A node becomes bound to one fixture tenant when it receives its first attempt, including after expiry. Fixture quota rows and the global ceiling limit pending work transactionally. They do not set customer quotas.

Operations counts each queued fixture once. It reports multi-slot requests first, followed by paused pool dispatch, no eligible node online, no GPU matching the job's memory and digests, and all compatible nodes busy. The remaining fixtures are eligible for a future poll. Several eligible jobs can share the same available node, so that count does not predict concurrent capacity. The observation excludes expired leases from busy capacity and leaves their recovery to the next claim poll.

Repeat a claim after a lost response to retrieve the current assignment. On a later poll, expiry or revocation requeues the job within its attempt budget. Renew and complete independently reject an expired or foreign attempt. A replay of an accepted completion returns the same digest receipt; a replacement digest is refused. Pause and drain prevent new decisions and permit the current lease to renew or finish.

## Inputs, outputs and results

A render job stores its assignment under its own SHA-256 digest, and the lease names that digest. The assignment lists the recipe, the inputs, the outputs with their size limits, and the time and disk limits. The node uses these routes, each of which checks the node credential and its live lease on the named attempt:

| Route under `/api/fleet/v1/attempts/:jobId/:attemptId` | What it does |
| --- | --- |
| `GET` | Returns the assignment. The node refuses it if the digest differs from the lease. |
| `GET /inputs/:name` | Streams one listed input. |
| `PUT /outputs/:name` | Stores one listed output, within its limit, only if its bytes match the digest sent with them. |
| `POST /progress` | Records the attempt's latest step. A repeated or late report changes nothing. |
| `POST /result` | Success needs every listed output uploaded. Failure or cancellation gives the job back at once. |

Uploads are stored by attempt and digest, so a late upload cannot change an accepted result. Another tenant's node gets the same answer as for an attempt that does not exist. Accepted outputs are read by the owning tenant only, through a fixture function without a route. The only input kind is a scene package. Datasets and weights are refused until a rights record can be checked at lease and at read (#454). An attempt sends one file for each output: the same file again is fine, another one is refused. An upload that arrives after its attempt has ended is deleted at once. A refused job stores nothing.

`expireAttemptFiles` finds the files of failed, lost and cancelled attempts and can delete them. It refuses to do anything until a number of days is recorded (D20), nothing runs it yet, and it never touches an accepted result. Input files are not cleaned up yet.

## Limits, retries and evidence

- **Approved bundles.** A node gets work only for the bundle it enrolled with, whatever else it reports. It enrols only with a worker bundle listed as approved in `fleet_releases`. Work for an unapproved bundle stays queued. Withdrawing a bundle ends its running leases at once, refuses its nodes on every call and cannot be undone. Revoking a signing key does the same for every bundle only that key signed. The digest is what the node reports about itself, not proof of what it runs.
- **Device classes.** The enrolment code says which kind of device the operator let in: `cpu`, `gpu-simulated` or `gpu`, and `cpu` if it says nothing. A node may report that kind or `cpu`. Any other report is refused, so a simulated GPU cannot rename itself. This binds a node to what a person approved; it is not proof of hardware. A job asks for `cpu`, `gpu-simulated` or `gpu`. GPU work goes only to a slot of exactly that class. A software renderer behind a GPU interface is `gpu-simulated`. The accepted result records `cpu-reference`, `simulated-gpu` or `unqualified-gpu-report`. Nothing here can record a measured GPU result: that needs a run on approved hardware.
- **Repeated requests.** The same request admits one job. The same request ID for different work is refused.
- **Retries.** The first retry after a failure or a lost lease is immediate, the second waits 15 seconds and later ones a minute. A job that used every attempt is dead-lettered with the cause and last step of each attempt.
- **Run time.** A lease never runs past its attempt's own limit (run time plus five minutes for transfers), however often it is renewed.
- **Compute limit.** Each tenant has a total of device time. Admission reserves every attempt a job may make; finished attempts count only the time they used. A tenant without a limit gets no work. These are fixture values, not approved budgets, and contain no prices.
- **Sharing.** The queue keeps places for tenants with nothing pending. A node can be given up for a tenant that has none; this is [off by default](fleet-fairness.md).
- **Node health.** A node whose last three attempts failed, expired or were handed back on three different jobs gets no more work until an operator resumes it. A job its owner cancelled does not count.
- **Receipts.** A node makes an Ed25519 key when it enrols and signs every result, success or failure, together with the assignment, the attempt and the bundle digest. The service refuses an unsigned or altered result and keeps the receipt of each accepted one, in the same transaction. A receipt shows which enrolled node answered. It does not prove that the node ran honest software.
- **Output check.** Before a result is accepted, each output must have the first bytes of a PNG or parse as JSON, as assigned. This is not a malware scan and does not decode images.

`worker/services/fleet/operations.ts` pauses and resumes a pool, drains, resumes and revokes a node, cancels and requeues a job, approves and withdraws a bundle, and revokes a signing key. Each change and its audit row are one transaction, and a repeated operation ID repeats the answer. There is no HTTP route: which actions an operator may take waits for the owner (#130).

`node --import tsx --test native/agent/fleet-service.test.ts` runs the node agent and the CPU reference renderer against the Worker in local emulation: a 320×180 preview and a 1280×720 still from one frozen take, a lost completion reply, a restart after upload, and an input altered in transit. It is CPU evidence only.

Run `npm run test:worker -- --maxWorkers=2 worker/test/fleet-leases.test.ts worker/test/fleet-control.test.ts worker/test/fleet-registry.test.ts` against disposable local D1. The recovery fixture advances a synthetic clock across the 30-second lease boundary and verifies one accepted result after reassigning from a simulated disconnected node. The outcome is evidence of ordering, not a measured recovery SLA or a staging drill. Tenant and global caps, cancel and recovery are fixtures; there are no new customer job routes.

The owner-controlled staging target, release/admission contract, a deployed agent connection, a schedule for the clean-ups, durable scheduling wakes and spending reconciliation remain separate. D20 log retention has no recorded value, so there are no stored attempt log objects or lifecycle changes in this fixture.

The Operations console's Fleet view shows the fixture scope and observation time, pool dispatch state, GPU memory and node state, pending work, and unsupported multi-slot requests. It presents unavailable telemetry as unavailable and missing readings as “Not reported.” Chromium coverage opens the existing granted and denied Operations routes, then checks the Fleet view with a real unavailable response and a synthetic roster. Keyboard access and axe run at desktop and phone widths. Fleet mutation controls await #130.

The existing restore harness also completed a fresh disposable D1/R2 drill on the tested fleet branch. It restored nine referenced objects, checked every SHA-256, reopened scene revision 4 with matching asset bytes, and refused a second restore into the populated target. The run measured 14.8 seconds from the first target write through verification; this is a local observation. [Restore receipt](evidence/recovery-drills/codex-18-local-restore.json)
