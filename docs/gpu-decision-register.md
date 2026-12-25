# GPU infrastructure decisions for the owner

This page helps the owner fill in the register in [#439](https://github.com/Scenographist/scenographist/issues/439). **That register is the only place a decision counts.** Nothing here is an approval, and no agent fills in a "Recorded" cell.

State read on 25 December 2026: every "Recorded" cell in #439 is blank and its change log is empty.

## Reported in a working session, not recorded

Issue comments or a working session say the owner answered these. That is not proof, so anything that costs money, changes production or cannot be undone still treats them as open.

| Item | Reported | Where | To make it count |
|---|---|---|---|
| D1, first-party direction | Ratified in a session only | #440 | Write D1 in #439 |
| Licence list for automatic passes | Accepted, with 15 exceptions for development-only packages. `sharp`/libvips is not approved. | #441 | Record the list and the `sharp` decision |
| D1, first-party direction | "Allow an exception". Which service, for what and for how long is not named yet. | Session 29, 25 December 2026 | Name the exception, then write D1 |
| D3, RunPod | Serverless is out. Plain machines from the same vendor may be compared. | Session 29 | Write D3 |
| D5, GPU API | WebGPU on Vulkan | Session 29 | Write D5 |
| D8, managed services | No, keep them out | Session 29 | Write D8 |
| D10b, building the bundle | Hosted CI builds. A second machine builds again and must match. Signing happens elsewhere. | Session 29 | Write D10b |
| D13, evidence | A rented machine is enough | Session 29 | Write D13 |
| D14, shading | Flat shading is fine for the first release | Session 29 | Write D14 |
| D17a, environment | A new non-production environment only for the fleet | Session 29 | Write D17a, then someone creates it |
| 25% margin rule | Applies to hosted-model resale. It is not a GPU price. | #361 | D18 stays open |

D8 in `docs/project-files.md` and D9 in `docs/draw-input.md` belong to #158. They are different decisions with the same numbers.

## Decide first

These seven unblock the most work, in this order.

| Key | Question | Options | What each leads to | Needed before deciding | Unblocks |
|---|---|---|---|---|---|
| D1, D23 | Is hosted AI switched off for good, and when do users see it? | (a) Record D1 and a date, a notice and the credit treatment. (b) Record D1 now and D23 later. | (a) allows the final cutover. (b) allows replacement text and quarantine work; users see no change. | The draft notice in #440 | #372, #440, #442 |
| D5 | Which GPU API do our render kernels use? | (a) Headless WebGPU on Vulkan. (b) Raw Vulkan. (c) CUDA. | (a) less code, but third-party prebuilt binaries to register. (b) more of our own code, fewer binaries. (c) NVIDIA only, and needs D24 first. | Every binary in the #441 register. The software comparison is done and favours neither (a) nor (b). | #446, #391, #392, #447 |
| D24 | Which NVIDIA terms are accepted, and do we ship the driver? | (a) Use the provider's boot image and ship nothing. (b) Ship the driver or runtime ourselves. | (a) the driver stays outside our digest. (b) needs redistribution rights and a larger bundle. | NVIDIA's terms read at source and entered in #441 | #447, the first rental |
| D10b, D12 | Who builds the worker bundle, and who holds the signing key? | Build: hosted CI, an owner machine, or a rented CPU machine. Key: a hardware token, an offline machine, or a key service. | Hosted CI puts a third party in the build path. A rented builder needs its own approval. A key service is a new dependency (D8). | None. The review tool and the signing interface exist, with an empty list of trusted keys. | #447, enrolment outside tests |
| D17a, D17b | Which non-production environment, and what may Cloudflare cost? | An isolated staging environment with a ceiling per data class, or none yet. | Without it, fleet routes answer only in tests, so no real node can enrol. | A storage estimate per data class | #376, #381, #388, #390, #450 |
| D2a, D3 | Which provider, and does RunPod stay out? | (a) One isolated account at zero spend. (b) Owned hardware only. D3: serverless is out; plain machines from the same vendor qualify or not. | (a) needs the #443 record first. (b) avoids rental and its privacy questions, and needs a machine. | `docs/raw-gpu-provider-review.md` filled in privately | #415, #456, #479 |
| #130 list | Which fleet actions may an operator take? | Accept, trim or refuse: pause and resume a pool, drain, resume and revoke a node, cancel and requeue a job, approve and withdraw a release, revoke a signing key. | The actions work and are audited in tests, but have no route or button until this is recorded. | Operate permission separate from read (#130) | #390 |

## The rest

| Key | Question | Consequence | Needed before deciding |
|---|---|---|---|
| D2b | Approve one rental: account, region, GPU, driver, boot image, bundle digest, inputs, total cap, deadline, launches | Nothing is rented without it. A new bundle or backend needs a new approval. | D2a, D5, D24, D14, D20 (logs), and the offline gates in #439 |
| D4 | How much of the engine is our own: renderer, CAD kernel, viewport | Sets the size of #41, #378, #382 and #389 | None |
| D6 | Third-party weights and training data, per model: never, comparison only, starting point, or production. Customer projects as training data: default no. | "Never" makes #31 and #394 fully our own training. Anything else needs a rights record per model. | #454 |
| D7 | May malware scanning wait until after the first release? | Yes: accept only formats we parse ourselves. No: a separate scanner job (GPL-2.0, not linked) comes first. | None |
| D8 | Do provider-managed Kubernetes, key storage or databases count as raw compute? | "No" keeps them out | None |
| D9 | Steam Audio, acoustic data and generated audio | Blocks a synthesis model in #393. The sine-wave ambience needs none of them. | Licences read at source |
| D10a | Which outside services may the Worker call? | Sets the allowlist in #372 | The inventory in `docs/first-party-execution-audit.md` |
| D10c | GitHub, hosted CI and any alert channel | Without a channel, alerts stay on the admin page | None |
| D11 | Merge order for open pull requests | Wrong order repeats conflict work | A current list |
| D13 | Is a rented machine enough evidence for #388 and #391? | "No" keeps both open until an owned machine runs them | None |
| D14 | Is flat shading with one light and no shadows acceptable for the first release? | "No" adds a renderer project before any rental | The CPU stills in #391 |
| D15 | Will customer code or plugins ever run? A dedicated tier? | "Yes" needs a stronger boundary than process isolation | None |
| D16 | Delete or quarantine the old server and adapters, and when? | #453 cannot delete before it | #442, #372 |
| D18 | GPU price for customers | No customer GPU charge until then | Repeated cost measurements |
| D19 | Cloudflare features beyond the five named, such as Cron Triggers | Decides whether the clean-up sweep can run in the Worker | None |
| D20 | How long to keep logs, staging files, renders, weights and data | No log store or deletion rule before it (#450) | None |
| D21 | A venue-local runtime and published formats | Later work | None |
| D22 | Keep #439 as a tracker or fold it into #150 | Housekeeping, but #439 says it is blocked on it | None |
| D25 | Train and run models on our own kernels, or a named framework | Blocks all of #455, even the toy model | D24 if the framework uses CUDA |
| D26 | Video codec for review files | H.264 through x264 brings GPL and patent questions | None |
| D27 | May a node enrol without a person, and within what limits? | Default is no: one-use codes from an operator | D28, #449 |
| D28 | May the Worker call the provider's control API, and which exact paths? | Until then the policy stays closed and sweeps run from an operator's machine | D2a |
| D29 | Keep or remove the Spark splat viewer | Old worlds may stop displaying if it goes | Its publisher and licence |
| D31 | Who receives the first handoff pack, and in which tool? | Needed for the first release's receiver check | None |
| FFmpeg | Accept the prebuilt packages or remove them (#442) | Blocks video encoding in a bundle | #441 |

D30 is not used.

## Every key in one table

What each decision waits for, what it holds up, and what changes in operation when it is recorded. The order is that of the register in #439. "Nothing" means that the owner can answer today.

| Key | Waits for | Holds up | What changes when it is recorded |
|---|---|---|---|
| D1 | Nothing | D23, #372, #440 | Workers AI and hosted generation become forbidden, not just unused. The binding is removed in a later release. |
| D22 | Nothing | #439 itself | Only where this list lives. |
| D23 | D1 | #372, #442, #453 | Users lose hosted features on that date. Reserved and bought credits need a rule before it, because a refund cannot be undone. |
| D10a | The outside-call inventory | #372 | The Worker refuses every host not on the list. A forgotten host is an outage. |
| D10b | Nothing | D12, #447 | Fixes who could alter a bundle before it is signed. |
| D24 | NVIDIA's terms, read at source, in #441 | D2b, #447 | Shipping the driver needs redistribution rights and a bigger bundle. Using the provider's image leaves the driver outside our digest. |
| D2a | The private provider review (#443) | D2b, D28, #415 | One account exists, with its own spending limit. Only the named regions may ever hold the approved inputs. No money is spent yet. |
| D2b | D2a, D5, D14, D20 (logs), D24, and D12 for a signed bundle | #415, #391, #456, #479 | **This is the one that spends.** It fixes one offer, region, input list, total, shutdown time and number of launches. Anything else needs a new approval. |
| D3 | Nothing | D2a | Decides whether plain machines from that vendor may be compared. |
| D5 | Nothing more in software | #446, D2b, D25 | One backend is built and goes into the bundle. Changing it later repeats the twelve kernels, the bundle and the rental. |
| D7 | Nothing | First release | "Later" limits uploads to formats that our own code reads. |
| D11 | A current list of pull requests | Every merge below | See [the order for the fleet](#merge-order-for-the-fleet-d11). |
| D13 | Nothing | Closing #388 and #391 | "No" means an owned machine is needed as well. |
| D14 | The CPU stills in #391 | D2b | "No" adds a renderer project before any rental. |
| D17a | Nothing | D19, #376, #381, #388, #390, #415 | The fleet routes open in that environment only. Its two origins become the only hosts a node may reach. |
| D17b | A size per data class | #450, D20 | Sets a storage ceiling and an alert. Without it nothing limits what logs and staging cost. |
| D20 (logs) | D17b | D2b, #450 | The clean-up of attempt logs can be switched on. It deletes for good. |
| D31 | Nothing | First release | A named person can test the handoff pack. |
| D4 | Nothing | #41, #378, #382, #389 | Sets how much engine we write ourselves. |
| D6 | A rights record per model (#454) | #31, #393, #394, #455, #479 | Any model weight may enter only for the recorded purpose. Until then none is downloaded, not even for a test. |
| D8 | Nothing | D12 if a key service is wanted | "No" rules out managed Kubernetes, key services and databases. |
| D9 | Licences read at source | #393 | Opens or closes the use of acoustic data. |
| D10c | Nothing | #390 | Alerts can leave the admin page. |
| D12 | D10b | D2b, #447 | One public key enters the trusted list. A lost key means withdrawing every bundle it signed. See [the procedure](worker-bundle.md#signing-a-release-d12). |
| D15 | Nothing | Any customer code | "Yes" needs separate machines or VMs: process isolation is not enough. Today a node serves one tenant for life, so **the fleet needs at least one node for each tenant with work.** |
| D16 | #442 and #372 | #453 | The old server is deleted or kept apart. Deleting cannot be undone without a backup. |
| D18 | Repeated cost measurements | Charging customers | GPU time gets a price. |
| D19 | D17a | #449, #450 | Clean-up can run on a schedule in the Worker. Until then a person runs it. |
| D20 (rest) | D17b | #450, #454, #455 | Renders, weights and data get an end date. |
| D21 | Nothing | Later work | None now. |
| D25 | D24 for a framework that uses CUDA | #455, #394 | Fixes what our own models train and run on. |
| D26 | Licences | #392 | Review video gets a codec. |
| D27 | D28, #449 | #451 | Nodes can enrol without a person, within a node limit and a spending limit. |
| D28 | D2a | The provider adapter, #449, #456 | The Worker or an operator's tool may call the named API paths and no others. |
| D29 | Its publisher and licence | #442 | Removing the viewer can make old worlds stop displaying. |
| FFmpeg | #441 | #392, video in a bundle | Accepted packages stay, or video encoding goes. |

### Shortest path to the first rental

1. **Answer today:** D1, D3, D5, D8, D10b, D13, D14, D17a.
2. **Then:** D24 after its terms are read, D12 after D10b, D17b with sizes, D2a after the private review.
3. **Then:** D20 (logs), and D28 with the exact paths of the chosen provider.
4. **Software that starts only then:** the GPU renderer, the provider adapter, the node's proxy, and the fleet routes in the approved environment.
5. **Last:** D2b, for one rental.

### Merge order for the fleet (D11)

Two pull requests both add a migration numbered 0038, and the repository refuses a new migration that is numbered below an existing one. This order needs only one change of number:

1. [#960](https://github.com/Scenographist/scenographist/pull/960) (0038 and 0039; it contains #961, which was merged into its branch and never reached `main`)
2. [#977](https://github.com/Scenographist/scenographist/pull/977) (no migration; it contains #960)
3. [#979](https://github.com/Scenographist/scenographist/pull/979) (0040)
4. [#965](https://github.com/Scenographist/scenographist/pull/965) (0041)
5. [#791](https://github.com/Scenographist/scenographist/pull/791), renumbered from 0038 to 0042

#859, #913, #914 and #956 are in `main`. Checked on 25 December 2026. If #791 merges first, #960 has to be renumbered instead, and #979 and #965 after it.

## What the software already assumes

Each default is the closed one, so a later decision opens something instead of closing it.

- Fleet routes answer only in the test environment.
- The list of trusted release keys is empty, so no bundle can be approved.
- A tenant has no device time until someone sets it.
- Assignments accept scene files only, not weights or datasets.
- No GPU renderer is compiled in, and every shipped recipe is a CPU recipe.
- A cloud node refuses to start until its proxy checks are measured.

## Eleven infrastructure decisions, ready to act on

For each: what must exist first, the choices, and how to show that the choice works. **None is decided.** Record an answer in #439.

### 1. Provider, account and region (D2a, D3)

- **First:** the private criteria and subprocessor records from [the review template](raw-gpu-provider-review.md).
- **Options:** (a) a large general cloud: fine-grained tokens and regions, often a wait for GPU quota. (b) a GPU-focused provider with whole virtual machines: check token scope and proof of deletion with care. (c) owned hardware: no rental, but it does not complete #415. Container marketplaces and serverless endpoints do not qualify.
- **Qualify:** at zero spend, show that a read-only token can list, that it cannot create, and that the limit in the next decision is visible in the account. Create nothing.

### 2. Spending limit (D2b)

- **First:** a dated offer, so that `estimateBound` can compute the worst case up to the shutdown time, with disks and transfer.
- **Options:** (a) a prepaid balance equal to the limit. (b) a provider-side stop set when the machine is created, plus our limit. (c) our own sweep only, which the template allows only when it is rehearsed first. A budget alert is not a limit.
- **Qualify:** the approval step must refuse a total one unit too low. Later, the bill must be at or below the total.

### 3. Hosted execution cutover (D1, D23)

- **First:** the notice drafted in #440 and the treatment of unused credits.
- **Options:** (a) one date for everything. (b) capability by capability, each with its manual path first. (c) record the direction now and the date later.
- **Qualify:** switch the policy in a non-production environment. New hosted work must be refused, running work must settle once, and old assets must still open.

### 4. Driver redistribution and licensing (D24)

- **First:** the driver and runtime terms read at source and entered in #441.
- **Options:** (a) use the driver in the provider's boot image and ship nothing. (b) install it at boot from the vendor. (c) put it in our bundle, which needs redistribution rights.
- **Qualify:** the review must find no vendor file in the bundle for (a) and (b). Every run records driver version and boot image.

### 5. Runtime framework (D5, D25)

- **First:** nothing more in software. Both render candidates passed [all twelve kernels](backend-spike.md#all-twelve-kernels) with identical results, on a software device.
- **Options for rendering (D5):** headless WebGPU, raw Vulkan or CUDA. **For models (D25):** our own kernels or a named framework. They are separate decisions.
- **Qualify:** the same kernel cases on the approved GPU, with its real rasteriser and at least 8 bits of sub-pixel precision, then the still against the CPU reference. Register every binary first.

### 6. Signing authority (D12, D10b)

- **First:** a named person who holds the key, and a second one who can revoke it.
- **Options:** (a) a hardware token. (b) an offline machine. (c) a key service, which also needs D8. The builder should not be the signer.
- **Qualify:** follow [the signing procedure](worker-bundle.md#signing-a-release-d12). The holder makes the key, not an agent. Sign one bundle, review it on another machine, then revoke a trial key and show that the same bundle is refused.

### 7. Network isolation and metadata access (#448)

- **First:** the two exact origins a node may reach, from D17a.
- **Options:** (a) a proxy on the node with the host firewall. (b) the provider's firewall plus a proxy, if it can filter by host name. (c) recipes without a network and an agent with open egress, which today's gate refuses.
- **Qualify:** on a local virtual machine first. All eight checks in [boot posture](fleet-boot-posture.md) must pass, with a third host behind the same network as the negative case. Then the same on the first node, before its code is read.

### 8. Worker enrolment (D27, D13)

- **First:** D17a, and the operator action list in #130.
- **Options:** (a) one code from an operator for each node. This is today's rule. (b) automatic codes within a node limit and a spending limit. (c) codes tied to a provider's machine identity, where one exists.
- **Qualify:** a used, expired or voided code, an unapproved bundle and a revoked node must all be refused in the approved environment.

### 9. Hardware capability attestation (no key yet)

- **First:** the owner decides what a customer may be told. The device a node reports is its own statement.
- **Options:** (a) trust the report and compare the image with the CPU reference. This is today's rule, labelled `unqualified-gpu-report`. (b) add known-answer kernel runs and timing, which are harder to fake but prove nothing cryptographically. (c) hardware attestation, only on GPUs and hosts that offer it. It needs a new key in #439, vendor terms and a verifier.
- **Qualify:** a node that lies about its GPU must fail. For (b), run the kernel cases on a software device that claims to be a GPU. For (c), reject a replayed and an altered report.

### 10. Storage retention and cleanup (D20, D17b)

- **First:** a size estimate for each data class.
- **Options:** one period for each class: staging, attempt logs, released renders, bundles and backups. Staging and logs need an answer before the first rental. The rest can follow.
- **Qualify:** in the approved environment, put one object of each class past its period. It must go, a released render must stay, and the receipt must list both.

### 11. External receiver tooling (D31, D26)

- **First:** a named person who did not make the scene, and the tool and version they use.
- **Options:** (a) a still or scene pack opened in a 3D tool. (b) an image sequence with a sidecar in a film tool. (c) a review video, which needs D26 for its codec.
- **Qualify:** the receiver reports the 2.20 m opening, the shifted cue time and the take digest without help, and records tool, version and date.
