# First-party execution audit

CODEX-15 inspected main at `b0e4b44840a9d7805c7d242fe53fa99ffddad7dd`. The proposed controls run offline. The dependency register identifies unresolved findings without recording owner acceptance. Current provider settings, deployments and customer records retain their existing behavior.

## Runtime paths

| Surface | Current evidence | Remaining work |
| --- | --- | --- |
| Worker generation and iteration | `worker/routes/generation.ts` reaches generation helpers and constructs an explicit Meshy request. `worker/services/generation.ts` contains AI binding and Gateway code. | Apply the approved workload policy before dispatch. |
| Briefs and commands | `worker/services/assistanceModels.ts` defaults to refusing hosted hosts. `breakdown.ts` and `sceneCommands.ts` still contain binding call sites. Manual and deterministic breakdown endpoints already exist. | Build exclusion and per-feature cutover evidence under D1 and D23. |
| Dress, Parts and Worlds | `worker/services/dress.ts` maps quality to providers. `worker/routes/parts.ts` quotes Tripo. `worker/routes/worlds.ts` can submit World Labs jobs and also has a separate scan upload path. | Gate executable destinations and verify historic reads and manual paths separately. |
| SAM 3D | `worker/services/sam3d.ts` uses a RunPod Serverless API for submission and job control. `gpu/sam3d/` keeps the handler, pose and benchmark paths. | First-party replacement under #31 and #388, followed by the applicable D16 decision. |
| Queue, DLQ and durable jobs | `worker/queue.ts`, `worker/services/jobs.ts` and `worker/durable/GenerationJob.ts` previously defaulted incomplete request identity to Meshy. Active durable work still has provider polling and cancellation paths. | The separate #372 PR handles missing identity. Coordinated cutover still needs explicit policy, old-consumer isolation and replay, late-result and settlement proof. |
| Legacy Express | `dev:legacy`, `build:legacy`, `start` and the Replit deployment command expose the legacy build and start paths. `server/routes.ts` calls `server/services/aiGeneration.ts` for generation and iteration. | D1/D23 govern the operational cutover. D16 governs disposition of the source. |
| Sound | The source scan of `shared/sound-effects/` found no fetch call or network URL. | Keep the local effect path and audit consuming modules as their dependencies change. |

The client build enters through Vite and the Worker through `wrangler.toml`. On the inventory branch at `451d757926cf5ae59c1ac8722c379a709a75e223`, `npm run build:client` and Wrangler 4.171.1 `deploy --dry-run --outdir <temporary-directory>` passed. The emitted Worker JavaScript contained all four Meshy, Tripo, World Labs and RunPod Serverless host literals and five `.AI.run(` matches. The built browser assets included the Spark module. The Worker and browser JavaScript had no matches for the three legacy OpenAI, Hugging Face and Zoo call host literals. These are build observations. They do not prove outbound execution or absence of indirect calls. [Wrangler dry-run documentation](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy)

The npm lockfile also includes development and Express dependencies. Its package counts describe the lock, and actual shipped contents need resolved bundle inventories. The GPU container has separate Python requirements and a CPU lock. The register records the npm advisory client, GitHub dependency review, receiver tools, Spark and legacy FFmpeg candidates. Feed terms, package-level receiver declarations, dataset and weight rights, and the actual #447 node bundle still need evidence. Spark's publisher repository names World Labs Technologies, Inc. and publishes MIT terms. The exact locked package and D29 stay open. [Spark publisher licence](https://github.com/sparkjsdev/spark/blob/main/LICENSE) · [npm audit feed](https://docs.npmjs.com/cli/v11/commands/npm-audit/)

## Execution policy

`worker/services/executionPolicy.ts` decides whether a job may leave Scenographist's own machines. The variable `EXECUTION_POLICY` controls it. Unset or `hosted-legacy` keeps today's behaviour. `first-party-only`, or any value not recognised, refuses every provider, because none is approved as first-party yet. **No committed configuration sets it:** the date, what people see and the treatment of credits are decision D23.

| Entry | With hosted work refused | Test in `worker/test/execution-policy.test.ts` |
| --- | --- | --- |
| Image, 3D, CAD, iterate, dress, dress several, world, split, image to layout, brief breakdown | 503 before a job, quote or message exists | each request, with every provider key set |
| Command rail | Fixed rules answer; a request they do not read proposes nothing, and no model runs | same |
| Chat | The message is saved and answered with the refusal; no model runs | same |
| Queue: first delivery, last attempt, dead-letter replay | Job ends as failed, its quote is removed, the message is acknowledged | three delivery counts, each delivered twice |
| Retry and regenerate | 503; the ended job is unchanged | both actions |
| Poll of a job the provider had accepted | Job ends with "inspect the provider before retrying" and is marked for provider reconciliation; task id and quote are kept | alarm, then a late alarm and a late delivery |
| Cancel | Cancelled here; no provider call | accepted job |

Every case counts outbound `fetch` and Workers AI calls and expects none; the submission cases also expect no job, queue message or credit reservation. Control cases run a sample of the same paths with the policy off and expect a call or a job. These are local tests with synthetic keys. They say nothing about a deployed environment.

Still open for the cutover: D23 itself and the old Express server, which this policy does not cover.

## Checks

`node scripts/ci/dependency-policy.mjs ci HEAD^1` compares unresolved npm paths, versions, integrity and licence declarations. The owner approved the list of accepted licences on 22 December 2026 ([record](https://github.com/Scenographist/scenographist/issues/441#issuecomment-7968671689)): 0BSD, Apache-2.0, BlueOak-1.0.0, BSD-2-Clause, BSD-3-Clause, CC0-1.0, ISC, MIT, Unlicense and Zlib. CI refuses a new unresolved entry or expansion of the base register's known findings. The runtime quarantine scan reports changed bytes and newly detected references in the configured runtime paths. It is a static candidate and currently reports findings without gating runtime changes.

Many lockfile entries have no licence field. For those, `lockEvidence` in the register records the licence that the published package states about itself, with its version, tarball URL, integrity hash, licence file hash and the date it was read. A row applies only while the version, URL and integrity hash all match the lockfile, and only to a licence already on the list. `node scripts/ci/dependency-policy.mjs installed` compares every row with `node_modules`; the `validate` job runs it after `npm ci`, which has already checked each tarball against its integrity hash. A package's own statement is not legal review. An SPDX expression passes only when every licence in it is on the list.

`devExceptions` holds the owner's exceptions for 15 development packages: lightningcss and axe-core (MPL-2.0) and caniuse-lite (CC-BY-4.0). Each covers one exact version and integrity hash, and stops applying if the lockfile no longer marks the package as a development dependency.

On 22 December 2026 the 872 lockfile packages split as 729 on the lockfile licence, 96 on dated evidence, 15 on an owner decision and 32 unresolved: 14 sharp/libvips packages, 10 for the FFmpeg path (#442), Spark (D29) and seven that state no licence in `package.json`.

`node scripts/ci/dependency-policy.mjs strict HEAD^1` exits nonzero while unresolved lock entries or matched runtime files remain. This check is available for rehearsal. `node scripts/ci/dependency-policy.mjs bundle <inventory.json>` validates an explicit versioned component list with linkage information and refuses unknown, unverified or forbidden entries. GPL/LGPL linkage is refused. Tool or package names in the register are evidence records. The workflow check verifies literal apt and pip installs against declared tool names and requirement-file inputs. Scripted installers and verified evidence for the emitted product and node inventories remain release work.

## Owner decisions

| Work | Decision still needed | Engineering after decision |
| --- | --- | --- |
| #439 | D22 is blank. Choose a sub-tracker or keep the plan under #150. | Publish the decided tracker structure. |
| #440 | D1 is blank in the register. The #372 draft amendment does not fill it. D23 is blank. | Apply historical notices and exact issue-body proposals under the chosen direction, then repeat the inventory. |
| #441 | The licence list and development exceptions are approved. Decide sharp/libvips (LGPL) and the seven packages with no stated licence. D10c covers external CI feeds, D24 driver/runtime terms, D29 the viewer and #442 the FFmpeg exception. | Verify actual bundle inputs and applicable terms before release. |
| #442 | D1 and D23 are blank. D23 needs the date, user-visible behavior and credit treatment. | Exclude managed model and Express execution together with tested manual alternatives, then switch the quarantine check to enforcement. |
| #453 | D16 is blank. Choose quarantine or deletion and timing. D29 and the #31/#388 replacement remain separate. | After #442 and #372 cutover evidence, test historic world/asset/receipt/price-card reads and only then apply the approved cleanup. |
| #443 | D2a, D2b and D3 remain owner gates for account, rental and raw-service eligibility. | Use the unfilled criteria and execution-location templates for an owner review. |

Source of record for these decision IDs is [#439](https://github.com/Scenographist/scenographist/issues/439) and the program tracker is [#150](https://github.com/Scenographist/scenographist/issues/150).

## Uncertain generation outcomes

A lost submission response, interrupted submission watchdog, or interrupted
poll that may have started another paid stage leaves the job in `failed` with
the `provider-outcome-unknown` reason. So does every other ending of a job the
provider had accepted that is not the provider's own final answer: no answer
within the checks allowed, hosted work switched off, a provider key, clearance
or price that changed while it ran, or a source that is no longer available.
A world shows the ending in the scene, and is not generated again while its
latest run is unresolved. Job reads expose
`reconciliationRequired` for these records and for historical rows with the
known interruption messages. The original job, recorded credit estimate, task
reference and existing output keys remain available to the owner.

Queue redelivery skips these jobs. Individual Retry, scene-wide Retry and
regeneration from the uncertain request cannot create a continuation. The
render queue leaves the existing record and outputs visible. A late submission
response can attach the task ID to the original failed record for reconciliation.
It cannot restart the poller or cancel the accepted task automatically. This
control applies to ambiguous outcomes independently of the provider cutover.
