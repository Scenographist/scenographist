# native/cloud: #415 offline cloud pilot

This folder holds everything the first rented-GPU run needs that can be built and tested without renting anything. It uses a local fake control plane (`native/agent/testing/mock-control-plane.ts`), a fake provider and a fake clock (`lifecycle.ts`), a synthetic offer priced in the ISO test currency `XTS` (`fixtures/offer.ts`), and a plan that is never applied.

```bash
node --import tsx --test native/cloud/*.test.ts native/agent/*.test.ts
npx tsc -p tsconfig.native.json
```

| File | Purpose |
| --- | --- |
| `INVENTORY.md` | Offline inventory, tasks 1–10, with file and line citations and measured sizes. |
| `HANDOFF.md` | Meter inputs and capacity for S06, runtime-policy dependencies for S01, Q1 receipt mapping for S12, and outstanding GPU and film evidence. |
| `image.ts` | Versioned build manifest, node readiness (driver, GPU inventory, backend self-check, image revision), provenance, and build and boot timings. |
| `offer.ts` | Offer record, the seven owner approval gates, the decision record, and the unapplied, credential-free provisioning plan. |
| `budget.ts` | Bound in integer micro-units through the shutdown deadline, the admission guard, the #361 infrastructure ledger, and local customer settlement (at most once per job). |
| `lifecycle.ts` | Fake provider with a provider-side scheduled stop, teardown with one teardown id across retries, and a leftover report. |
| `bundle.ts` | Offline worker bundle (#447): a repeatable tar built only from inputs named by digest, and the hosted-registry check. |
| `bootstrap.sh` | First program on a node: checks the bundle's size and digest before anything can ask for enrolment. |
| `operator.ts` | Private run template, teardown receipt template, bill reconciliation states, and operator-only follow-ups. |

The agent side lives in `native/agent`. The cloud host profile is optional (`config.ts`), and the readiness gate stops a node from enrolling or claiming. The agent drains at `expiresAt − drainMs` and refuses work that would outlive the VM.

**Not done here:** owner approvals, any provider call, a real GPU backend, observed timings, VRAM, device or driver, a bill, or console verification of teardown. See `OPERATOR_ONLY` in `operator.ts` and the gates in #415. The control-plane, scheduler and ledger behaviour shown in tests is a fake that belongs to S06 (#376/#381/#361). It is not a protocol proposal.

## Scaling nodes to the queue (#451, fake provider only)

`provision.ts` creates and removes fake GPU machines to match the queue, using the real registry and lease code in `worker/test/fleet-provision.test.ts`. Nothing calls it outside that test.

- A machine is created only for waiting work, and only if the #449 fixture caps have room. No approved limits means no machine.
- Every create carries the time the provider itself stops the machine. A create whose answer was lost is repeated with the same id.
- Identity is revoked before the machine is destroyed. A destroy that fails keeps its place in the node limit and is retried.
- A machine that has served one tenant is destroyed when that tenant has no more work.
- Automatic enrolment is off until limits are recorded (D27). An operator can issue one single-use grant for a machine this provisioner created.

`egress.ts` refuses any provider API request whose method and path are not listed. The list and the host are empty until the owner decides D28.

Not covered: a provider account, a durable store for the provisioner's own list of machines, and a schedule. The list lives in memory here, so the independent sweep is what finds a machine after a crash.

## AWS adapter (#1442, not connected)

Nothing calls it. No account, region, machine type, call list or cap is approved, and there is no default for any of them. It was tested only against a stand-in (`testing/fake-aws.ts`).

| File | Purpose |
| --- | --- |
| `aws-api.ts` | Signs and sends the listed calls, and reads the answers. No vendor SDK |
| `aws.ts` | Creates, checks and removes one machine, and lists everything billable with the farm's tag |
| `aws-role.json` | The least the keys may do, with placeholders. Not checked by AWS |

- **No cap, no launch.** An incomplete approval refuses before any request. Machines can still be checked and removed after an approval is withdrawn.
- **The stop time is AWS's own.** EC2 has no stop time for an ordinary machine, so a one-time EventBridge schedule terminates it. It can only be made after the launch. If AWS does not confirm it, the machine is terminated at once. **For those seconds the machine has no stop**, and if our side dies exactly then, only the independent sweep finds it.
- **A lost answer is safe.** The same launch request again gives the same machine.
- **Removed means gone:** the machine, its disks and its schedule. A machine that AWS does not list yet is not taken for gone.
- **For D28:** a list of methods and paths cannot limit AWS, because every EC2 call is `POST /`. The adapter checks the call's name instead (`PROVISION_CALLS`, `INVENTORY_CALLS`). The Worker's own allow-list needs the same.
- **AWS also sells hosted models.** No such call is in the list, and only the hosts `ec2` and `scheduler` in one region can be reached.

Still open: the #443 record and D3, prices and spend (the cost reader), the network and its allow-list, the account runbook, and one real machine created, used and removed.

## Google Cloud adapter (#1443, not connected)

As for AWS: nothing calls it, nothing is approved, and it was tested only against a stand-in (`testing/fake-google.ts`). `google-api.ts` sends the listed calls and exchanges a service account's key for short tokens. `google.ts` creates, checks, removes and lists machines.

- **The stop time is in the launch request.** Google deletes the machine and its disk at that time, so there is no moment without a stop.
- **Accepted is not made.** The adapter waits for Google's result and passes on its short reason, for example `ZONE_RESOURCE_POOL_EXHAUSTED` when no such machine is free.
- **A lost answer is safe.** The name is fixed by the machine's id, and an existing machine counts only if its label and end time match.
- **A list with a silent zone is an error,** never a short list.
- The machine gets no outside address and no Google identity, so it needs a NAT to reach the Worker.

Permissions for the two service accounts: `compute.instances.create`, `.get`, `.delete`, `.setLabels`, `compute.disks.create`, `.delete`, `.list`, `.setLabels`, `compute.images.useReadOnly`, `compute.subnetworks.use` and `compute.zoneOperations.get` for the first, and `compute.instances.list`, `compute.disks.list`, `compute.addresses.list` and `compute.snapshots.list` for the reader. This list comes from reading, and Google has not checked it. **Google cannot limit a role by label**, so use a project that holds only the farm.
