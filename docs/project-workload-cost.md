# Project workload cost and capacity evidence

The cost calculator takes a dated tariff, an identified project revision and distinct attempt records. Keep normal, burst, backlog and interrupted scenarios separate in input. Record attempted requests, actual starts and accepted outputs separately. Meter unsuccessful work and refusal overhead, and record repair, support and refunds explicitly. The result labels its environment, observation basis and tariff kind. An unknown quantity or rate leaves the per-start and per-accepted totals unavailable. Enter measured zeros explicitly. The calculator does not apply a margin or publish customer prices.

The local synthetic tests exercise accounting arithmetic, cancellation, unknown work, reserved credits and concurrent retries. To complete the capacity witness, run the four workloads against an owner-approved isolated account. Record project size, browser frame time and peak memory, Worker CPU and wall time, subrequests, D1 rows and latency, R2 volume and operations, queue age and retries, coordinator backlog, and egress. Save observations and the dated account tariff together. Include refused work and recovery time. Record available limits before the run and stop at the separately approved admission boundary.

The terminal settlement adapter can reconcile one D1 reservation against an accepted job with metered usage, or a cancelled job with proof that the provider accepted no work. The cancel operation records proof for a queued job with no recorded start. For a job the consumer has already claimed, the consumer can record that it stopped before dispatch or received an explicit provider refusal. An in-flight submission can have neither a provider ID nor a start timestamp, so those missing fields alone leave the reservation held. Historical cancellations without affirmative evidence also remain held. The release additionally checks that no outputs were recorded. This is an internal seam for the future accounting dispatcher. Binding attempt identity, the provider-policy epoch, the pause controls and result attachment into live dispatch requires a separate integration and evidence.

## Local verification

Run `npm run test:worker -- worker/test/export-lifecycle.test.ts worker/test/export-recovery.test.ts worker/test/export-stored-bytes.test.ts` to replay the existing export witnesses. On main `b0e4b448` plus the accounting change, all 89 cases passed in local Worker emulation.

| Scenario | Fixture | Observed outcome |
| --- | --- | --- |
| Normal | Completed archive with a versioned manifest | The response reads each listed object once and returns the stored bytes. |
| Burst | 101 files with the second queue send failing | Recovery produced one succeeded package with all 101 files. |
| Backlog | Waiting finaliser, stalled package and queue outage | Slow files retained their pending state. A spent stall budget stopped a stalled package, and the bounded sweep recovered queued work. |
| Interrupted | Reader cancellation and a lost R2 write acknowledgement | The active read stopped without opening later files. Redelivery retained the winning bytes, and retry returned the full archive. |

These fixtures exercise boundaries and recovery across file counts. Their run does not provide account CPU or cost telemetry. Before selecting hosted workloads, compare the actual account configuration with [the Workers platform limits](https://developers.cloudflare.com/workers/platform/limits/).
