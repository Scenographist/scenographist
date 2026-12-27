# What each GPU infrastructure issue still needs

State on 27 December 2026, on `main`, for the 30 issues of the first-party GPU work. "Software" means it ran on CPUs in local emulation. No issue here has GPU evidence. Decision keys are explained in [the decision register](gpu-decision-register.md), and the steps are in [the runbooks](gpu-runbooks.md).

Only [#443](https://github.com/Scenographist/scenographist/issues/443) appears to meet its acceptance. The owner should check it before closing, because two rows of the template say "Owner decides" where the issue asks for yes or no.

| Issue | Software in place | Still needed to close |
|---|---|---|
| #31 image to layout | Calibrated box fitting as an agent job, on drawn masks | D2a, D3. A real calibrated photo, and a GPU run that saves a reopenable scene. |
| #372 first-party execution | A policy switch refuses hosted work. Running jobs now wait for reconciliation when it is turned on. | D1, D10a, D23, then the switch on in production by the owner |
| #375 data and evaluation | Evaluation examples and split checks | More examples per discipline, blind professional ratings |
| #376 machine registry | Enrolment, automatic credential renewal, revocation, device classes, receipt keys | D17a, then one local and one dedicated machine enrolled |
| #381 scheduling | Leases, retries, dead letters, limits, one tenant per node, and [sharing nodes](fleet-fairness.md), off by default | D17a, D19. Queue and Durable Object wake-up in a deployed environment. |
| #388 outbound agent | Isolation, receipts, restart, crash and full-disk recovery, and finished work kept through an outage | D13. One real outbound run from an owner-operated workstation. Resumable upload, once outputs may pass today's 32 MiB (D17b). |
| #390 farm operations | Audited actions in the service, without a route or buttons | The approved action list and separate operate permission (#130), then the keyboard flow in a browser |
| #391 reference still | CPU still through the real service | D5, D14, #446, then part 5 of the runbooks |
| #392 film sequence | 24 CPU frames, with only frame 12 repeated | D26, a GPU run, and an import into a named film tool |
| #393 sound synthesis | A seamless two-second ambience as an agent job, no model | D9 for a model. A listening check across the seam, and a measured run on a named owned node. |
| #394 first specialist | Baseline rules only | #375 frozen, D6, D25, then training under an approved plan |
| #415 first rental | [The whole procedure as code](gpu-commissioning-runbook.md), rehearsed on a made-up provider with CPU stills | Every offline gate in #439, then D2b |
| #439 decisions | The decision register and [one approval sheet](gpu-approval-sheet.md) | The owner's entries |
| #440 direction text | Inventory and proposed wording | D1, D23, then the owner applies the text |
| #441 licence register | Register and CI check | The accepted list, `sharp`, D24, D29, FFmpeg, and seven packages that state no licence |
| #442 quarantine | Candidate list and check | D1, D23, FFmpeg |
| #443 provider criteria | Template, subprocessor record, account checklist | The owner's review |
| #444 backend comparison | Both candidates pass all twelve kernels on a software device | Every binary in the register, then the comparison as a CI job |
| #446 GPU renderer | [Exact specifications](render-kernels.md), CPU references, conformance tests, and a harness that writes a device receipt. No GPU renderer is compiled in, on purpose. | D5 recorded, the binaries accepted in #441, then the kernels in the product's renderer and the CI job |
| #447 worker bundle | A real CPU bundle: rebuilt independently with the same bytes, measured, reviewed, booted and enrolled in local emulation. Revoking a key stops its nodes. | D10b, D24, D12, D17b, D5. A signature, a store, the owner's acceptance of Node's licences (#441), and a boot on a rented machine. |
| #448 node security | Recipes with no network, no privileges and no view of the agent or the host's files. Memory, process, disk and output limits enforced by the kernel where a control group is available; GPU work is refused elsewhere. Processors and run time are enforced too, also when the agent hangs. | The proxy and metadata checks on a local VM, then on the first rented one. Scratch on a volume keyed only in memory. |
| #449 sweeps and caps | Fake-provider drills. The admin page lists what a sweep removed or could not remove. | D28, D19 and the cap values. Alert records on the admin page. |
| #450 IDs and logs | Request, job, attempt and node IDs line up; failure kind and last step are stored. Each attempt has one log without free text. CI refuses hosted observability services. [Losing a node and claim times](gpu-fleet-measurements.md) are measured on the CPU fixture. | D20 for how long logs are kept, and the lifecycle rule. The node count and limit for the load test. |
| #451 automatic nodes | Fake-provider provisioning | D27, D28. Off by default. |
| #452 tenant isolation | Cross-tenant refusals, quotas, one tenant per node | D15, regions, quota values, and deletion evidence |
| #453 remove old adapters | Nothing deleted. Stored drafts now open without a current model price. | D16, D29, after #31 and #442 |
| #454 weights and data rights | Assignments cannot carry weights or data. CI refuses hub tokens and downloads. | D6, D17b, and the ingest store with its rights records |
| #455 train and infer | Nothing on purpose | D25 before even the toy model |
| #456 second provider | The same procedure passes on two made-up providers with only another adapter | A first provider in use, then D2a and D2b again |
| #479 SAM 3D on a GPU | A record to fill in, its checker and an independent output check | A GPU runner and spending approval, or retirement if D6 rules the model out |

## Qualification matrix

**Implemented**: the code is in `main`. **Local**: tested here, on CPUs, in emulation. **Hardware**: shown on a real GPU or a real node. **Staging**: shown in a deployed non-production environment. The last two are empty for every row, because neither exists yet.

| Capability | Implemented | Local | Hardware | Staging | Blocked by |
|---|---|---|---|---|---|
| Recipe file and network isolation, no privileges | Yes | Yes, also as an ordinary user and as root on emulated Ubuntu 24.04 and 26.04 machines, with the [AppArmor profile](fleet-boot-posture.md). Without it the agent refuses to start. | No | No | A real node |
| Memory, process, disk, output and processor limits | Yes | Control groups version 1 in full. Version 2: as root in CI, and the start-up overruns as an ordinary user in an emulated machine. | No | No | A real node |
| Run time limit without the agent, and no process left | Yes | Yes | No | No | A real node |
| GPU memory limit for one recipe | No | No | No | No | A GPU. One job at a time is the only protection. |
| Proxy and metadata block for the agent itself | Checker only | Made-up observations | No | No | A local VM, then D2b |
| Enrolment, renewal, revocation, quarantine of a node | Yes | Yes | No | No | D17a |
| Signed releases and key revocation | Yes | Yes, with keys made for the test | No | No | D12. No release key exists. |
| Same bundle from two builds | Yes | Yes, CPU bundle | No | No | D10b recorded, D24 |
| Clean-up of files from failed attempts | Yes, off | Yes | No | No | D20 |
| Leases, retries, dead letters, cancellation | Yes | Yes | No | No | D17a, D19 |
| One customer for each node | Yes | Yes | No | No | D15 |
| Sharing nodes between customers | Yes, off | Yes, made-up time | No | No | D15, D27 |
| Creating and destroying machines | Made-up provider only. The real command refuses. | Yes | No | No | D2a, D2b, D28 |
| Spending limits and reconciliation | Made-up bills only | Yes | No | No | D2b, the limits |
| Attempt logs | Yes | Yes | No | No | D20 |
| Twelve render kernels | CPU reference, and a comparison program | On a software device | No | No | D5 recorded, #441, a GPU |
| GPU renderer in the product | No | No | No | No | #446 |
| CPU still and 24-frame shot through the service | Yes | Yes | Not applicable | No | D17a |
| SAM 3D | Handler, record and checks | CPU tests with made-up output | No | No | D6, licences, D2b |
| Rights records for weights and data | Fixture only | Yes | No | No | D6, D17b |
