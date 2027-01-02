# Project workload matrix

What small, typical and large projects cost the Worker, and where each kind of work may run (#577). Every number here is from **local emulation with synthetic projects** on one 4-CPU machine, on 2026-12-22. None of it is production throughput, account usage or a device benchmark.

- Results: [`measurements/2026-12-22-workload-matrix-local.json`](measurements/2026-12-22-workload-matrix-local.json), with fixture names, revision, build versions, every attempt and its cost.
- Test: `worker/test/workload-matrix.test.ts`. It asserts counts and outcomes. Durations are recorded and never asserted.
- The cost arithmetic is the calculator in [project-workload-cost.md](project-workload-cost.md).

## Measured projects

| | Small | Typical | Large |
| --- | ---: | ---: | ---: |
| Objects | 10 | 100 | 500 (the cap) |
| Scene document, bytes | 3,986 | 37,506 | 190,979 |
| Archive bytes: previs | 11,467 | 82,655 | 398,473 |
| Archive bytes: stage | 13,941 | 79,114 | 373,905 |
| Archive bytes: engine | 14,739 | 109,408 | 544,097 |
| Archive bytes: BIM | 28,897 | 263,082 | 1,321,494 |
| R2 bytes written, whole run | 217,273 | 1,683,660 | 8,313,044 |
| Bytes downloaded | 82,996 | 613,381 | 3,011,882 |
| D1 rows read + written | 2,160 + 558 | 2,140 + 558 | 2,154 + 558 |
| D1 time, local ms | 84 | 81 | 130 |
| R2 operations | 69 | 69 | 69 |
| Subrequests, whole run | 855 | 855 | 855 |
| Most subrequests in one request or queue batch | 42 | 42 | 42 |
| Whole run, local ms | 2,226 | 2,150 | 5,129 |

Size changes bytes and time. It does not change the number of database, storage or queue calls. The small objects used here are boxes and lighting fixtures. Imported or generated meshes were not measured.

### Browser

The Studio in Dress mode, headless Chromium 158 drawing **in software** (SwiftShader), a 703 × 582 view, with the camera orbiting for 8 seconds. The script stops unless the Studio's own readout shows the camera turning.

| | Small | Typical | Large |
| --- | ---: | ---: | ---: |
| Triangles drawn | 332 | 1,412 | 6,212 |
| Median frame, ms | 16.7 | 16.7 | 16.7 |
| 95th percentile frame, ms | 16.7 | 16.7 | 33.4 |
| Longest frame, ms | 16.8 | 16.8 | 50 |
| Lowest rate the Studio showed, fps | 60 | 60 | 35 |
| Peak JavaScript heap, MiB | 25.2 | 33.2 | 82.2 |

## Scenarios

Each project size runs all four. Expected and observed agree in every row for all three sizes.

| Scenario | Expected | Observed |
| --- | --- | --- |
| Normal: one export of each kind, in turn | 4 succeed, no retries | 4 succeeded, 0 retries, at most 5 messages queued |
| Burst: 6 exports requested before any is processed | 4 accepted, 2 refused with 429 before any storage or queue use. The scene and an earlier archive stay readable. | As expected. At most 19 messages queued |
| Backlog: the queue refuses every send, 5 exports requested, then 10 edits to one revision at once | 4 accepted and kept, 1 refused. One edit saved, nine told to reload (409). After the queue returns, every export finishes even when its last message arrives first. | As expected. 10 edits waited on the scene's one coordinator, 4 message retries |
| Interrupted: cancel after one file, export again, stop a download part way | The finished file is kept, the cancelled package is never offered as whole, and the second export and a full download succeed | As expected |

Dead letters are covered by existing tests in `worker/test/export-recovery.test.ts`: a message whose repair cannot be recorded is left for the dead-letter queue, and the sweep recovers a package whose messages all went there. This run did not use a real queue or dead-letter queue.

## Thresholds

| Threshold | Value | Where |
| --- | --- | --- |
| Exports in progress, per member and project | **4 (new)** | `MAX_OPEN_EXPORTS_PER_PROJECT` in `worker/routes/exports.ts` |
| Objects / scene document | 500 / 1,000,000 bytes | `shared/scene.ts` |
| Files in one archive | 4,096 | `MAX_ARCHIVE_FILES` in `worker/routes/exports.ts` |
| Messages in one queue send | 100, the platform's limit | export dispatch |
| Messages in one consumer batch | 5 | `wrangler.toml` |
| Deliveries of one message | 3 | `MAX_START_ATTEMPTS` in `worker/queue.ts` |
| Subrequests in one invocation, test ceiling | 1,000, a tenth of the paid default of 10,000 | the matrix test |

[Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [Queues limits](https://developers.cloudflare.com/queues/platform/limits/) were read on 2026-12-22. **The account's own limits have not been checked.** Do that before choosing hosted workload sizes.

The new bound counts queued and running exports. It is checked again inside the insert, so requests arriving together cannot pass it. Finishing or cancelling an export frees a place. Repeating a request with the same `Idempotency-Key` still answers with the first package while the project is full. A plan with no files is not counted. The bound applies to each member separately, so a project with several members can have more than four in progress.

Each export file is its own queue message, and archives are streamed from storage one file at a time.

## Every limit, and what a person sees

Values are read from the code and `wrangler.toml`. A crowded place stays usable for the people already in it: a limit refuses the newcomer, not the work in progress.

| Limit | Value | When it is reached |
| --- | --- | --- |
| Requests per person | 100 a minute (`RL_DEFAULT`) | 429 |
| Sign-in, sign-up, password and assistant-connection (`/api/oauth`) requests per address | 10 a minute (`RL_AUTH`) | 429. **An office or school behind one address shares this.** |
| Requests that start generation, a breakdown, an export or a chat message, per person | 30 a minute (`RL_GENERATION`) | 429 |
| Connected-assistant (MCP) requests per person | 120 a minute (`RL_MCP`) | 429 |
| Review link, per link and address: reads / files / password tries and comments | 120 / 600 / 10 a minute | 429 |
| All review links together, per address: pages and comments / files | 600 / 600 a minute, counted before the link is looked up | 429. An office that opens many different links at once shares this. |
| Live connections to one scene, editors and reviewers together | 100 (`worker/durable/SceneGraph.ts`) | 503. The person can still open the saved scene. |
| Live reviewers on one link | 12 (`MAX_REVIEWERS_PER_LINK`) | 503, asking them to try when someone leaves |
| Generation jobs running at once, per person | 4 (`RUNNING_CAP` in `worker/queue.ts`) | The next job stays queued and starts later |
| Size of one uploaded project file | 25 MB | Refused before storage |
| Storage per account | None until `ACCOUNT_STORAGE_LIMIT_BYTES` is set. The size is an owner decision. | 413 for an upload. A generated file is still kept. |

A 429 from a request limit has `Retry-After: 60`, the length of every window. The script below counts one without it as a fault.

Cloudflare counts these request limits separately in each of its locations, so they are approximate.

### Where the platform would give way first

From Cloudflare's own pages, read 2026-12-27:

| Part | Platform figure | What it means here |
| --- | --- | --- |
| The one D1 database, shared by everyone | One query at a time. A 1 ms average gives at most about 1,000 queries a second; too many waiting gives an "overloaded" error ([limits](https://developers.cloudflare.com/d1/platform/limits/)). | The first shared limit to watch. Query time decides the ceiling, and it has not been measured on an account. |
| One scene's Durable Object | About 1,000 requests a second, a soft limit and not a promise ([limits](https://developers.cloudflare.com/durable-objects/platform/limits/)) | Each scene has its own object, so a busy scene slows only itself. |
| One queue | 5,000 messages a second, 250 consumers at once ([limits](https://developers.cloudflare.com/queues/platform/limits/)) | Unlikely to be reached before the database is. |

## Many people at once

`scripts/capacity/crowd.mjs` starts a throwaway local Worker on a free port, signs up made-up people, and gives each a project, two open tabs and a review link with several reviewers. They edit once a second for the time given, export, and ask for generation, which is off and refused. It fails if an accepted edit is missing or appears twice, if an editor misses a live update, if an answer is an unexplained 5xx, or if a 429 does not say when to try again.

On 2026-12-27, on one 4-CPU machine shared with other work: 8 people, 26 live connections, 25 seconds, 169 accepted edits, no fault. An edit took 94 ms at the median and 162 ms at the 95th percentile. That is one short local run, **not a capacity figure**. Several people editing the same scene are not covered yet. The run on an account, and the 24-hour soak, need the staging environment (#1317) and an approved budget.

## Cost

List prices from Cloudflare's public pages, read 2026-12-22, tariff `cloudflare-list-2026-12-22`. Included monthly allowances are ignored and rates are rounded up. Every D1 row is priced as a written row and every R2 operation as Class A, so the known part is an upper bound. Storage assumes 30 days.

| Per run: 17 requested, 14 started, 13 accepted | Small | Typical | Large |
| --- | ---: | ---: | ---: |
| Known part, all attempts, USD | 0.003035 | 0.003059 | 0.003272 |
| Of that, refused and cancelled attempts, USD | 0.000198 | 0.000198 | 0.000198 |
| Refunds, USD | 0 | 0 | 0 |
| **Cost per started export** | **unpriced** | **unpriced** | **unpriced** |
| **Cost per accepted export** | **unpriced** | **unpriced** | **unpriced** |

The totals stay unpriced because Worker CPU, repair time and support time are unknown. An export spends no credits, so there is nothing to refund. Do not divide the known part by the number of exports and quote it as a cost.

The calculator has no unit for these, so they are not in the table:

- Queue operations: 67 messages and 4 retries, about 205 operations at three per message plus one per retry. At $0.40 per million that is about $0.00008 per run.
- Worker requests and Durable Object use. Calls were counted; they were not priced.

## Where work runs

| Work | Where | When it cannot run |
| --- | --- | --- |
| Editing, 3D view, plan | Browser, with the scene's coordinator deciding saves | Over 500 objects or 1,000,000 bytes the edit is refused and the saved scene is unchanged. Split the scene. |
| Exports and archives | Worker queue, one file per message | Refused with 429 at four in progress, with the instruction to wait or cancel. Reads, drafts and earlier archives keep working. |
| Generation and analysis | Not in the Worker's own memory. Each needs a configured, permitted capability. | [Capabilities](capabilities.md) reports it off, and the request is refused before a quote or charge. Boxes and manual breakdown remain. |
| High-memory conversion, for example large CAD or mesh files | A separate machine. Never a Worker, whose memory limit is 128 MB. | Not offered from the Worker. Keep the original file and place a box of the same size as the lower-detail stand-in. |
| Full-frame stills and film | A separate GPU machine (#391, #392) | Not offered from the Worker. Use the Studio's live view. |
| Training and synthesis | A separate GPU machine | Not offered from the Worker. Author by hand. |

Fleet work stays gated behind #439. Nothing here enrols, rents or starts a machine.

## Not run

- Worker CPU, isolate memory and real latency on an account.
- Queue age, consumer concurrency and dead letters on a real queue.
- A Cloudflare invoice, to compare with the list prices.
- Repair and support time. Nobody was timed.
- A phone, a tablet or a computer with a GPU, and GPU or total process memory.
- Scenes with imported or generated meshes.
- Several members exporting from one project at once.
- A deployed release and rollback (#544).

## Run it again

```bash
npm run build:client
```

```bash
node scripts/capacity/browser.mjs --out /tmp/browser.json
```

```bash
node scripts/capacity/collect.mjs --browser /tmp/browser.json --out docs/measurements/<date>-workload-matrix-local.json
```

```bash
node scripts/capacity/crowd.mjs --people 8 --reviewers 3 --seconds 25 --out /tmp/crowd.json
```

Run the browser step on its own; other load changes the frame times. Commit first, so the revision in the file is the code that ran. None of these scripts is part of CI. The matrix test is, with no network use or paid call.

## Rollback

Revert the change. There is no migration and no stored format change, so saved packages and archives stay readable. The only effect is that a member can again have any number of exports in progress.
