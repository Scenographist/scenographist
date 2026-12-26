# GPU infrastructure decisions for the owner

This page helps the owner fill in the register in [#439](https://github.com/Scenographist/scenographist/issues/439). **That register is the only place a decision counts.** Nothing here is an approval, and no agent fills in a "Recorded" cell.

State read on 23 December 2026: every "Recorded" cell in #439 is blank and its change log is empty.

## Reported in a working session, not recorded

Issue comments say the owner agreed to these. The comments are not proof, so work treats them as open.

| Item | Reported | Where | To make it count |
|---|---|---|---|
| D1, first-party direction | Ratified in a session only | #440 | Write D1 in #439 |
| Licence list for automatic passes | Accepted, with 15 exceptions for development-only packages. `sharp`/libvips is not approved. | #441 | Record the list and the `sharp` decision |
| 25% margin rule | Applies to hosted-model resale. It is not a GPU price. | #361 | D18 stays open |

D8 in `docs/project-files.md` and D9 in `docs/draw-input.md` belong to #158. They are different decisions with the same numbers.

## Decide first

These seven unblock the most work, in this order.

| Key | Question | Options | What each leads to | Needed before deciding | Unblocks |
|---|---|---|---|---|---|
| D1, D23 | Is hosted AI switched off for good, and when do users see it? | (a) Record D1 and a date, a notice and the credit treatment. (b) Record D1 now and D23 later. | (a) allows the final cutover. (b) allows replacement text and quarantine work; users see no change. | The draft notice in #440 | #372, #440, #442 |
| D5 | Which GPU API do our render kernels use? | (a) Headless WebGPU on Vulkan. (b) Raw Vulkan. (c) CUDA. | (a) less code, but third-party prebuilt binaries to register. (b) more of our own code, fewer binaries. (c) NVIDIA only, and needs D24 first. | The #444 comparison, with every binary in the #441 register | #446, #391, #392, #447 |
| D24 | Which NVIDIA terms are accepted, and do we ship the driver? | (a) Use the provider's boot image and ship nothing. (b) Ship the driver or runtime ourselves. | (a) the driver stays outside our digest. (b) needs redistribution rights and a larger bundle. | NVIDIA's terms read at source and entered in #441 | #447, the first rental |
| D10b, D12 | Who builds the worker bundle, and who holds the signing key? | Build: hosted CI, an owner machine, or a rented CPU machine. Key: a hardware token, an offline machine, or a key service. | Hosted CI puts a third party in the build path. A rented builder needs its own approval. A key service is a new dependency (D8). | None. The review tool and the signing interface exist, with an empty list of trusted keys. | #447, enrolment outside tests |
| D17a, D17b | Which non-production environment, and what may Cloudflare cost? | An isolated staging environment with a ceiling per data class, or none yet. | Without it, fleet routes answer only in tests, so no real node can enrol. | A storage estimate per data class | #376, #381, #388, #390, #450 |
| D2a, D3 | Which provider, and does RunPod stay out? | (a) One isolated account at zero spend. (b) Owned hardware only. D3: serverless is out; plain machines from the same vendor qualify or not. | (a) needs the #443 record first. (b) avoids rental and its privacy questions, and needs a machine. | `docs/raw-gpu-provider-review.md` filled in privately | #415, #456, #479 |
| #130 list | Which fleet actions may an operator take? | Accept, trim or refuse: pause and resume a pool, drain, resume and revoke a node, cancel and requeue a job, approve and withdraw a release. | The actions work and are audited in tests, but have no route or button until this is recorded. | Operate permission separate from read (#130) | #390 |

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

## What the software already assumes

Each default is the closed one, so a later decision opens something instead of closing it.

- Fleet routes answer only in the test environment.
- The list of trusted release keys is empty, so no bundle can be approved.
- A tenant has no device time until someone sets it.
- Assignments accept scene files only, not weights or datasets.
- No GPU renderer is compiled in, and every shipped recipe is a CPU recipe.
- A cloud node refuses to start until its proxy checks are measured.
