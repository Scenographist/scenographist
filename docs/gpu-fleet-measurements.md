# Fleet measurements in local emulation (#450)

## What losing a node costs

An agent was killed at four points of a job, and another node took the job over. The recipe is a CPU fixture with four steps of one second.

| Killed after | Recipe time lost | Until the recipe runs again |
|---|---|---|
| Inputs checked | 0 s | 30.2 s |
| Half the recipe | 2.2 s | 28.3 s |
| Outputs written | 4.2 s | 25.8 s |
| Outputs uploaded | 4.2 s | 26.1 s |

Measured on 24 December 2026, one run, on one 4-processor machine with the real Worker in local emulation. Every job finished on its second attempt.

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

The nodes, the Worker and the database share four processors, so these times are not those of a deployed service. The owner has not set a node count or a limit, so there is no pass or fail. The third number below is that limit in milliseconds.

```bash
node --import tsx native/agent/testing/load-test.ts 20 100
```

## Attempt logs

Each ended attempt gets one log object, found with its IDs. It holds fixed event names, times and the recipe's peak memory, processes and processor time. There is no field for text, so a credential, a link or a file name cannot be sent. If a node crashed or was revoked, the service writes an empty log that says nothing was received; a trusted caller starts that step, and nothing schedules it yet (D19).

On the CPU fixture a log takes 581 bytes for a finished attempt and 524 for a failed one. No log is ever deleted yet: how long to keep them waits for D20, and the space counts against D17b. Observability is built on R2 and D1 only, and `scripts/ci/hosted-observability.test.mjs` fails if a hosted service on its list is added.
