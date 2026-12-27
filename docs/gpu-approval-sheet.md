# GPU approval sheet for the owner

One page for every approval the first GPU run needs. **It approves nothing.** An answer counts only when the owner writes it in the "Recorded" column of [#439](https://github.com/Scenographist/scenographist/issues/439). On 27 December 2026 every cell there is blank, including the answers given in working sessions.

[The decision register](gpu-decision-register.md) has every other key. [The commissioning runbook](gpu-commissioning-runbook.md) has the steps.

## Answer in this order

| # | Approval | Key | Recommended | Can be answered |
|---|---|---|---|---|
| 1 | Hosted execution cutover | D1, D23 | Record the direction and name any exception. Set the date later. | Today |
| 2 | Backend and framework | D5, D25 | WebGPU on Vulkan for rendering. Leave the model framework open. | Today |
| 3 | Worker image build | D10b | Hosted CI builds, a second machine rebuilds, neither signs | Today |
| 4 | Signing key | D12 | Hardware token, a named holder and a second person who can revoke | After 3 |
| 5 | Driver and software licences | D24 | Use the driver in the provider's boot image and ship nothing from NVIDIA | After its terms are read |
| 6 | Egress | D17a, D10a, D28 | One fleet-only environment. A node reaches its two origins and nothing else. | Today for D17a |
| 7 | Storage and retention | D17b, D20 | 50 GB alert, 100 GB ceiling, the periods below | Today |
| 8 | Node enrolment | D27, D13, D15 | One code from a person for each node. No customer code. | Today |
| 9 | Receiver and tool | D31, D26 | One named person who opens a still pack. No video yet. | Today |
| 10 | Provider, region, account, budget | D2a, D3, D2b | A whole virtual machine in one isolated account with a prepaid limit | D2a after the private review; D2b last |

A session answer already exists for D3 ("out, machines allowed"), D5 (WebGPU on Vulkan), D8 (no managed services), D10b (build yes, sign no), D13 (rented is enough), D14 (flat shading is fine) and D17a (separate fleet staging). For D1 the answer was "allow an exception" without saying which. **These need only be copied into #439.**

Text to paste for the session answers, if they are still right:

> D3: serverless is out; plain machines from the same vendor may be compared. D5: WebGPU on Vulkan. D8: no managed Kubernetes, key service or database. D10b: hosted CI builds the bundle, a second machine must reproduce it, signing happens elsewhere. D13: a rented machine is enough evidence. D14: flat shading is accepted for the first release. D17a: one non-production environment used only by the fleet.

## 1. Hosted execution cutover (D1, D23)

| Option | For | Against |
|---|---|---|
| Direction now, date later (**recommended**) | Unblocks #440 and the quarantine list. Users see no change. | Two decisions instead of one |
| One date for everything | Simple to announce | Features without a manual alternative disappear |
| Capability by capability | Each has its manual path first | A longer time with both in the code |

- **Needs:** the notice drafted in #440, and a rule for unused credits. A refund cannot be undone.
- **Say with it:** which service the exception covers, for what, and until when.
- **Then we do:** switch the policy in a non-production environment. New hosted work must be refused, running work must settle once, old assets must still open.

## 2. Backend and framework (D5, D25)

| Option for rendering | For | Against |
|---|---|---|
| WebGPU on Vulkan (**recommended**) | Less code, checks its own input, not tied to one vendor | Prebuilt crates to register in #441 |
| Raw Vulkan | Fewer dependencies | More of our own code for the same result |
| CUDA | Mature tools | NVIDIA only, needs D24 first, no candidate built |

- **Evidence:** both Vulkan candidates were rebuilt from source on 27 December and passed all twelve kernels with the same numbers as before, on a software device. That shows the arithmetic, not speed and not a GPU.
- **Then we do:** put the kernels in the product's renderer (#446) and run the qualification on the approved GPU. Changing D5 later repeats the kernels, the bundle and the rental.
- **D25** (what our own models run on) is separate and blocks only #455 and #394.

## 3. Worker image build (D10b)

| Option | For | Against |
|---|---|---|
| Hosted CI builds, a second machine rebuilds (**recommended**) | Repeatable. A changed build shows as another digest. | GitHub is in the build path |
| Owner's machine only | No outside party | One person, one machine |
| Rented CPU machine | Separate from CI | Its own approval and cost |

- **Evidence:** on 27 December `main` was built twice from separate downloads, without a network during the build: the same 140,573,696 bytes each time. The review keeps it in quarantine because nothing has signed it, as it should.

## 4. Signing key (D12)

| Option | For | Against |
|---|---|---|
| Hardware token (**recommended**) | The key cannot be copied | The token can be lost, so a second key must be ready |
| Offline machine | No purchase | The key is a file, so it can be copied |
| Key service | Audit log, several people | Breaks the answer to D8 |

- **Name:** the holder, and a second person who can revoke. The builder is not the holder.
- **Then the holder does:** [the signing procedure](worker-bundle.md#signing-a-release-d12). No agent makes, holds or sees the key. Trial first: sign, review elsewhere, revoke, and see the bundle refused.

## 5. Driver and software licences (D24, #441)

| Option | For | Against |
|---|---|---|
| Provider's boot image (**recommended**) | We redistribute nothing | The driver is outside our digest, so each run must record it |
| Install from the vendor at boot | We choose the version | Needs a third origin through the proxy, against 6 |
| Ship it in our bundle | Everything has one digest | Needs redistribution rights |

- **Needs:** NVIDIA's terms read at source and entered in #441. Nobody has done this yet.
- **Also open there:** Node's own licences, `sharp`, FFmpeg, and seven packages that state no licence.

## 6. Egress (D17a, D10a, D28)

| Option for a node | For | Against |
|---|---|---|
| Proxy on the node plus host firewall (**recommended**) | Filters by host name, and can be tested on a local virtual machine | We write and maintain it |
| Provider's firewall | Outside the node's reach | Often filters addresses only, and many hosts share one |
| Open egress for the agent | Nothing to build | Today's start-up gate refuses it, rightly |

- **A recipe never has a network**, whichever is chosen.
- **D28** names the provider API's exact methods and paths. Until then our tools can call none.
- **Then we do:** the proxy, and all eight checks in [boot posture](fleet-boot-posture.md) on a local virtual machine, before any rental.

## 7. Storage and retention (D17b, D20)

Measured on the fixture scene on 27 December. A real scene with textures will be larger, so the last column uses the limits in the code instead.

| Class | Measured | Proposed period | Most it can hold |
|---|---|---|---|
| Input package | 9.5 KB | With its job, then 7 days | 17 GB for 500 jobs at the 32 MiB limit |
| Uploads not yet released | preview 10 KB, final 44 KB, 4096 × 2304 183 KB | 7 days | 67 GB for 1,000 failed attempts with two files at the 32 MiB limit |
| Attempt logs | 581 bytes | 30 days | 0.6 GB for a million attempts |
| Released renders | as above | As long as the scene | Counts against the customer's storage |
| Bundles | 141 MB | The approved one and the two before it | 0.5 GB without a GPU renderer |

**Cost, verified:** Cloudflare's [published R2 price](https://developers.cloudflare.com/r2/pricing/), read on 27 December 2026, is $0.0185 per GB a month from 2027 (existing accounts from 15 March), after 10 GB free. Reading out is free. So 50 GB is about $0.74 a month and 100 GB about $1.67. Writes cost $4.50 per million after the first million; one attempt makes a handful. **Storage is not what makes the farm expensive.** The ceiling is there to catch a fault.

- **Deleting is final.** Logs are the only class with clean-up code, and it is off until a number of days is recorded.

## 8. Node enrolment (D27, D13, D15)

| Option | For | Against |
|---|---|---|
| One code from a person, used once (**recommended**) | Nothing joins unseen. This is what the code does. | Someone must be there |
| Automatic within limits | Scales by itself | Needs D28 and #449 first |
| Provider machine identity | No code to carry | Only some providers, and ties us to one |

- **D15:** recommended no. A customer's own code needs a separate machine for each customer, not process isolation.
- **A node's GPU is what the node says it is.** It never becomes evidence without the operator's record and the comparison with the CPU reference. Later options: known-answer kernel runs with timing, which are harder to fake but prove nothing by cryptography, or hardware attestation, which only some GPUs and hosts offer and which needs its own decision.

## 9. Receiver and tool (D31, D26)

| Option | For | Against |
|---|---|---|
| Still pack in a 3D tool (**recommended**) | Works today, no codec question | Shows no motion |
| Image sequence in a film tool | Shows timing | Larger files |
| Review video | Easiest to open | Needs D26 first: codec licences and patents |

- **Name:** a person who did not make the scene, their tool and its version.
- **Passes when:** they report the 2.20 m opening, the shifted cue time and the take digest without help.

## 10. Provider, region, account and budget (D2a, D3, D2b)

| Option | For | Against |
|---|---|---|
| GPU-focused provider, whole virtual machine (**recommended to compare first**) | Usually shorter waits for one GPU | Token scope and proof of deletion need care |
| Large general cloud | Fine-grained tokens, many regions | GPU quota can take days |
| Owned machine | No rental, no provider privacy question | Does not complete #415 |

- **The GPU must** offer Vulkan without a display and at least 8 bits of sub-pixel precision, on a whole machine with root. Containers and serverless do not qualify.
- **Region:** one, chosen by where the approved inputs may be. The first run uses only our fixture scene, so no customer data moves.
- **Prices: not verified.** Public list prices were looked up on 27 December. Search copies of the same official page disagreed, so no number is given here. The operator reads the live offer and keeps it in the private record.
- **Budget rule:** hourly price × hours to the shutdown time, plus disks, transfer and tax, × number of launches. `estimateBound` computes it, and approval refuses a total one unit too low. Recommended: 4 hours, 2 launches, and a prepaid balance equal to the total. A budget alert is not a limit.
- **D2b needs all of these:** account, region, GPU, driver, boot image, bundle digest, input digests, total, shutdown time, launches, and the person who tears it down. Anything else is a new approval.

## What waits after these

Written only once the answer names it: the provider adapter (D2a, D28), the node's proxy (D17a), the GPU renderer (D5) and opening the fleet routes in one environment (D17a). Operator buttons also wait for the action list in [#130](https://github.com/Scenographist/scenographist/issues/130).
