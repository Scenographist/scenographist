# Boot posture and data handling gates

The disposable-cloud agent refuses to start before reading an enrollment code when network and recipe-namespace evidence is unavailable. The current CLI supplies no live network witness, so cloud startup stays closed. Local and dedicated profiles retain their existing mock transport. The verifier takes kernel status fields and a bounded matrix of observations. Synthetic observations cannot authorize startup. It outputs only fixed check names, the effective UID and a validated capability mask. The cancellation test uses the fixture child's own PID to prove that the exact process exits on cancellation, even on a host without Linux procfs.

Run the software checks with `node --import tsx --test native/agent/*.test.ts native/render/*agent.test.ts native/cloud/*.test.ts`. These tests use fixture traffic and do not contact metadata endpoints. The Linux VM checks must run from the actual recipe namespace before activating a cloud node.

## Recipe isolation

With `"recipeIsolation": "required"` in its configuration, the agent runs each recipe through `native/agent/isolate.sh` in fresh Linux user, mount, network, IPC and process namespaces. The recipe has no IP network and no access to the host's sockets, runs as user 65534 without capabilities and can write only to its own attempt folder. Its file system holds the system programs in `/usr`, the installed bundle and that folder. Nothing else on the host is there: no private file, no socket file, no `/etc`, no other attempt and no agent process. Everything it starts ends with it.

Before enrolling, the agent runs a probe in the same way. It must fail to reach a port that is open on the host, both metadata addresses, an outside address and a socket file, and fail to read a private file on the host and one placed beside the identity. No setting of the whole machine under `/proc` may be writable. If the probe fails or cannot run, the agent does not start.

This is stricter than the proxy rule in #448 for recipes, because the agent moves their files for them. It does not replace the proxy: the agent's own traffic still needs it, so a cloud node stays refused with the three proxy checks unmeasured. A GPU recipe will also need the driver's device files and libraries added to that file system by name. None is shown today. It is not a VM boundary, and was tested on a Linux container, not on a rented machine.

## Limits on a recipe

Two mechanisms exist, and only the second is enforced by the operating system.

- **Sampled.** Always on. The agent looks at the recipe every 50 ms and stops it when it is over. A recipe can pass a limit between two looks, so this is not a hard limit.
- **Enforced.** On when the configuration names a `recipeCgroup`, a control group that this agent alone may manage. Then:

| Limit | What holds it | Hard limit? |
| --- | --- | --- |
| Memory | Control group, no swap. The attempt's files are kept in memory and count too. | Yes |
| Processes and threads | Control group (`tasks`, 512 by default) | Yes |
| Disk | The only writable place is a file system of the size left after the inputs, with at most 16,384 files. | Yes |
| Output size | Outputs are checked and copied after everything the recipe started has ended. | Yes |
| Network | The recipe has none. | Yes |
| Processor time of one process | `RLIMIT_CPU` | Yes |
| Processors all processes use at once | Control group (`cpus`: by default the machine's processors, shared equally between slots) | Yes |
| Run time | The agent's timer first. Five seconds later a watchdog outside the recipe ends it, also when the agent hangs or is stopped. If the agent is killed, the recipe ends with it. | Yes, with 5 seconds more |
| Processor time of all processes together | At most processors × run time, from the two rows above. A lower `cpuMs` is reached earlier, but by the agent reading the kernel's count. | Yes for the product, **no** for a lower `cpuMs` |

Before enrolling, the agent overruns the memory, file, process, disk, output, processor and run time limits for real. If one does not hold, it does not start. An unmeasured setting is never trusted.

**Without a `recipeCgroup` the agent refuses work that needs enforced limits:** every GPU recipe, a recipe marked `enforcedLimits`, and a job sent with `limits.enforced`. It does not offer such recipes to the service either. A rented machine does not start at all.

Because files count as memory, a job's `scratchBytes` must fit in the memory one recipe may use. A job that needs more disk than that is refused; it would need a real disk volume with a quota, which does not exist yet.

The machine needs `util-linux`, and on Ubuntu 26.04 also `util-linux-extra`, which holds `pivot_root`. Ubuntu's server and cloud images include both; its minimal ones do not. Without them the agent refuses to start.

**Run the agent as an ordinary user.** A root agent works too, and its recipes are held by the same walls, but a recipe is then still root to the kernel wherever it asks only who the owner is. One such gap was found on 27 December 2026 and closed: a recipe of a root agent could write settings of the whole machine under `/proc`, and the probe did not notice.

**Ubuntu 24.04 and later stop an ordinary user from isolating recipes** (`kernel.apparmor_restrict_unprivileged_userns`). Without a profile the agent refuses to start there. [The profile](../native/cloud/apparmor/scenographist-agent) allows it for the program of an installed bundle alone. As root, with the bundle in `/opt/scenographist/<name>/`:

```bash
install -m 644 native/cloud/apparmor/scenographist-agent /etc/apparmor.d/ && apparmor_parser -r /etc/apparmor.d/scenographist-agent
```

Shown on 27 December 2026 with the built bundle on emulated Ubuntu 24.04 and 26.04 machines with the restriction on, both with kernel 6.8. As an ordinary user the agent refused without the profile, passed the isolation probe and every limit with it, and refused again when the same program lay in another folder. As root it passed too, and the probe refused the sandbox from before the `/proc` fix. The emulated machines were slow, so the limit probes had eight times their usual time. No real node has run it.

Anyone on the machine who may start that program gets the same permission, so use it only on a machine that is nothing but a node. Do not switch the setting off for the whole machine.

**Not closed: `AF_VSOCK`.** A network namespace does not separate these sockets, which some virtual machines use to talk to their host. A recipe can open one. No reachable service was found or looked for. On a rented machine, check that `/dev/vsock` does not exist or block the module before customer work.

Install the bundle in a folder that every user can read, such as one under `/opt`. In a private folder of another user even an agent run as root cannot isolate a recipe, and it refuses to start.

Under systemd, give the service `Delegate=cpu memory pids` and `DelegateSubgroup=agent` (version 254 or later), and set `recipeCgroup` to the service's own group, for example `/sys/fs/cgroup/system.slice/scenographist-agent.service`. This unit has not been run on a real node.

A recipe also stops when the service has not answered a renewal for a whole lease (30 seconds): by then the work may have been given away.

Where this was tested:

- **Version 1:** every test in `native/agent/limits.test.ts`, on the file systems of Ubuntu 24.04 and 26.04 in a Linux container, as root and as an ordinary user who owns only the delegated groups.
- **Version 2:** the seven overruns of the start-up probe, with Linux 6.8 and the same two file systems in an emulated machine, as root and as an ordinary user. All held and nothing was left behind. Emulation is slow, so that run had longer time limits (12 seconds for run time instead of 1.5). In CI, on Ubuntu 26.04 with version 2, every other limit test passed as root on 26 December 2026. An ordinary user is refused there, as described above.

GPU memory has no such limit here. Nothing ran on a rented machine or a GPU.

| Baseline item | Gate | Evidence required |
| --- | --- | --- |
| Hostname-restricted proxy, direct egress block | Before first VM | Exact approved control plane and R2 origins pass through the proxy. Both origins and another Cloudflare-fronted host fail when contacted directly; the proxy refuses that third host. |
| IPv4 and IPv6 metadata block | Before first VM | The actual recipe process cannot connect to either metadata address. An unavailable or indeterminate check fails startup. |
| Non-root process and no capabilities | Before first VM | Record all kernel UID fields, empty capability sets and `NoNewPrivs` in the recipe execution context. |
| Provider image and guest agents | Before first VM | Identify approved image, cloud-init changes and guest agent presence for the reviewed launch. Preserve the owner decision about residual provider trust. |
| Encrypted scratch and resource boundaries | Before customer work | Ephemeral in-memory key, unreadability after power-off, and CPU, memory, disk and process limit evidence. |
| Tenant isolation | Before customer work | One tenant per VM for its lifetime, attempt-scoped storage grants, quota and negative authorization fixtures, and cleanup evidence. |
| Customer-supplied plugins, cross-tenant GPU sharing, confidential computing and Kubernetes policies | Outside current scope | Owner decision D15 governs any change. |

## Data classification

This table records evidence requirements. It does not set a residency region, deletion period or production quote.

| Class | Residency authority | Retention and deletion evidence |
| --- | --- | --- |
| Released inputs and their checksums | Owner-approved storage and execution regions for project data | Released-version deletion receipt; replicate/backup handling under the restore runbook. |
| Attempt transfers and unpublished outputs | Same approved execution region; only the assigned attempt may read or write | D20 for staging; verify scoped prefix removal and denial of a stale attempt grant. |
| Node scratch, including payloads and temporary renders | The assigned VM, one tenant for its lifetime | Attempt cleanup receipt, shutdown unreadability and teardown verification. Real GPU memory and shutdown evidence remain pending. |
| Released renders and derived assets | Owner-approved locations for released outputs | D20 (rest); scoped deletion evidence in origin store and backup recovery policy. |
| Attempt logs and identifiers | Owner-approved location for restricted operational metadata | D20 (logs) for the first run; D20 (rest) thereafter. No log retention rule is set while those decisions are blank. |
| Database snapshots and backups | Owner-approved isolated restore environment | Metadata and asset-manifest checksums, retention and deletion evidence from #131. |

D17a and D17b govern the staging target and Cloudflare budget. Provider and region approval, customer quotas, D20 retention, published subprocessor disclosure and any relaxation of VM lifetime isolation remain owner decisions. See the [decision register](https://github.com/Scenographist/scenographist/issues/439). Budget verification and confirmation for costly MCP requests and Fleet actions remain proposed acceptance for #142 and #390.
