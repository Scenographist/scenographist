# Fleet measurements in local emulation (#450)

## What losing a node costs

An agent was killed at four points of a job, and another node took the job over. The recipe is a CPU fixture with four steps of one second.

| Killed after | Recipe time lost | Until the recipe runs again |
|---|---|---|
| Inputs checked | 0 s | 30.2 s |
| Half the recipe | 2.2 s | 28.3 s |
| Outputs written | 4.2 s | 25.8 s |
| Outputs uploaded | 4.2 s | 26.1 s |

Measured on 24 December 2026, one run, on one 4-processor machine with the real Worker in local emulation. Every job finished on its second attempt. Repeated independently on 25 December on another machine: 30.2, 28.2, 26.0 and 26.2 s ([record](evidence/fleet/node-loss-2026-12-25.json)).

- **The wait is the lease.** A lease lasts 30 seconds and is renewed about every 10, so a job starts again 20 to 30 seconds after its node disappears.
- **A recipe starts again from its inputs.** The loss is all the work done so far, so a long recipe should be split. A shot already is: it loses one frame.
- **These numbers do not decide on interruptible rental.** They leave out the time to start a new machine and load a GPU renderer. Nothing here ran on a GPU or a rented node.

To repeat it (about three minutes):

```bash
node --import tsx native/agent/testing/interruption-record.ts
```

## How long nodes wait for work

Simulated nodes ask the real Worker for work over HTTP, upload two bytes and finish. One tenant, 100 jobs, one run per row on the same machine, 24 December 2026.

| Nodes | Claim, middle | Claim, 95th percentile | Slowest | Jobs finished | Jobs run twice | Refused requests |
|---|---|---|---|---|---|---|
| 5 | 20 ms | 46 ms | 51 ms | 100 | 0 | 0 |
| 20 | 27 ms | 98 ms | 101 ms | 100 | 0 | 0 |
| 50 | 34 ms | 148 ms | 235 ms | 100 | 0 | 0 |

The nodes, the Worker and the database share four processors, so these times are not those of a deployed service. The same test repeated on 25 December gave 45, 84 and, in three runs, 96 to 120 ms at the 95th percentile.

## The wider load test

The test now does all that a node does for a job: it reads the job and its input, renews its credential once, uploads, sends its log and finishes, and repeats every fifth result as if the reply was lost. Jobs are fed four at a time instead of one, so more nodes work at once. **Its times cannot be compared with the table above.** 25 December 2026, 4 processors, nothing else running.

| Nodes | Jobs, tenants | File | Claim: middle, 95th percentile, slowest | Jobs a second | Finished |
|---|---|---|---|---|---|
| 5 | 100, one | 2 B | 45, 83, 138 ms | 17.7 | 100 |
| 20 | 100, one | 2 B | 92, 158, 203 ms | 19.8 | 100 |
| 50, three runs | 100, one | 2 B | 84–93, 178–215, 221–223 ms | 15.7–19.0 | 100 each |
| 100 | 200, one | 64 KiB | 65, 136, 332 ms | 7.3 | 200 |
| 50, three lost | 200, split 70/20/10, and 12 that always fail | 64 KiB | 32, 110, 220 ms | 6.4 | 200 |
| 20 | 60, one | 4 MiB | 123, 603, 1,059 ms | 1.8 | 60 |
| 3 | 20, four tenants | 64 KiB | 11, 16, 54 ms | 0.1 | **5** |

Measured before the queue kept places for tenants with nothing waiting. [Sharing nodes](fleet-fairness.md) is the answer to the last row.

**No speed here is a pass or a fail.** The owner has set no node count and no limit. The fixture allows 20 waiting or running jobs in all, so at most 20 nodes work at once, whatever the node count.

| Question | Result |
|---|---|
| Lost nodes | 3 jobs came back after 30.0 to 30.1 s, which is the lease. The lost nodes' late results were refused, 3 of 3. |
| Work done twice | No job succeeded twice. 193 repeated results got the first answer again. |
| Quotas | No tenant had more than its cap waiting or running. |
| Failing jobs | All 12 were given up after two attempts each. Every other tenant's job finished. |
| Credential renewal | 95th percentile 34 to 208 ms with files up to 64 KiB, 511 ms with 4 MiB files. The old credential was refused each time. |
| Transfer | 14 MiB a second in both directions together, with 4 MiB files |
| Storage and database calls for a finished job | About 13 to 15 R2 calls and 18 to 21 rows written, admission included. Database statements rise from 22 to 137 as more nodes ask without getting work. |
| Logs | One for every ended attempt, about 430 bytes, none missing |

**A tenant can be left without any node.** A node serves one tenant for life. In the last row one tenant got all three nodes. The other three tenants got nothing, although the nodes were idle after its five jobs. The fleet needs a node for each tenant with work, or a rule that keeps a node back. That is part of D15 and D27.

[All runs](evidence/fleet/load-2026-12-25.json). To repeat one:

```bash
node --import tsx native/agent/testing/load-test.ts 50 200 --tenants a:70,b:20,c:10 --bad d:12 --lose 3
```

A third number sets a limit in milliseconds for the 95th percentile, once the owner has one. The test always fails on lost or repeated work, a wrong count or an unexpected answer.

## Attempt logs

Each ended attempt gets one log object, found with its IDs. It holds fixed event names, times and the recipe's peak memory, processes and processor time. There is no field for text, so a credential, a link or a file name cannot be sent. If a node crashed or was revoked, the service writes an empty log that says nothing was received; a trusted caller starts that step, and nothing schedules it yet (D19).

On the CPU fixture a log takes 581 bytes for a finished attempt and 524 for a failed one. The space counts against D17b.

**Counting.** `countAttemptLogs` compares one tenant's attempts in the database with the log objects in the bucket, both ways. It gives the number and size of the logs, ended attempts without one, and logs without an attempt. The step that writes empty logs now goes through every ended attempt. Before, it looked only at the latest 100, so an older gap was never filled.

**Clean-up is prepared and off.** `ATTEMPT_LOG_DAYS` has no value, and without one `expireAttemptLogs` refuses to run. After the owner records D20:

1. Set the number of days in `worker/services/fleet/attempt-log.ts`, in a reviewed pull request.
2. Call it without `remove`. It lists how many logs and bytes are past their time and deletes nothing.
3. Call it with `remove`. It deletes for good, one page at a time, and expired logs are not written again.

Nothing schedules these steps yet (D19). Observability is built on R2 and D1 only, and `scripts/ci/hosted-observability.test.mjs` fails if a hosted service on its list is added.
