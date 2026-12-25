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
| `POST /result` | Success needs every listed output uploaded. Failure or cancellation gives the job back at once. |

Uploads are stored by attempt and digest, so a late upload cannot change an accepted result. Another tenant's node gets the same answer as for an attempt that does not exist. Accepted outputs are read by the owning tenant only, through a fixture function without a route. The only input kind is a scene package. Datasets and weights are refused until a rights record can be checked at lease and at read (#454). Files of abandoned attempts are not cleaned up yet (D20).

`node --import tsx --test native/agent/fleet-service.test.ts` runs the node agent and the CPU reference renderer against the Worker in local emulation: a 320×180 preview and a 1280×720 still from one frozen take, a lost completion reply, a restart after upload, and an input altered in transit. It is CPU evidence only.

Run `npm run test:worker -- --maxWorkers=2 worker/test/fleet-leases.test.ts worker/test/fleet-registry.test.ts` against disposable local D1. The recovery fixture advances a synthetic clock across the 30-second lease boundary and verifies one accepted result after reassigning from a simulated disconnected node. The outcome is evidence of ordering, not a measured recovery SLA or a staging drill. Tenant and global caps, cancel and recovery are fixtures; there are no new customer job routes.

The owner-controlled staging target, release/admission contract, a deployed agent connection, orphan cleanup, durable scheduling wakes and spending reconciliation remain separate. D20 log retention has no recorded value, so there are no stored attempt log objects or lifecycle changes in this fixture.

The Operations console's Fleet view shows the fixture scope and observation time, pool dispatch state, GPU memory and node state, pending work, and unsupported multi-slot requests. It presents unavailable telemetry as unavailable and missing readings as “Not reported.” Chromium coverage opens the existing granted and denied Operations routes, then checks the Fleet view with a real unavailable response and a synthetic roster. Keyboard access and axe run at desktop and phone widths. Fleet mutation controls await #130.

The existing restore harness also completed a fresh disposable D1/R2 drill on the tested fleet branch. It restored nine referenced objects, checked every SHA-256, reopened scene revision 4 with matching asset bytes, and refused a second restore into the populated target. The run measured 14.8 seconds from the first target write through verification; this is a local observation. [Restore receipt](evidence/recovery-drills/codex-18-local-restore.json)
