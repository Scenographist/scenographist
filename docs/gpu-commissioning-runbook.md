# Commissioning the first disposable GPU

Status: offline rehearsal only. The owner decision register is [#439](https://github.com/Scenographist/scenographist/issues/439), and the single-rental evidence belongs to [#415](https://github.com/Scenographist/scenographist/issues/415). Record decisions privately. Leave account IDs, signed URLs, tokens, quotes and customer inputs out of the PR and tracker.

## Required owner records

| Record | Required values |
| --- | --- |
| D2a and #443 | Approved raw-compute provider, isolated account, a provider-side quota/cap, permitted regions and inputs, and subprocessor review. |
| D5 and D24 | Backend decision based on the software comparison, approved driver/runtime treatment, and a compatible machine, image and driver. |
| D10b, D17a and D17b | Approved bundle build location, isolated environment, dated Cloudflare limits and storage ceiling. |
| D20 (logs) | Retention and deletion for the first run's staging and logs. D20 (rest) governs subsequent attempts. |
| D2b | Exact offer and rate source date, account and region, boot image, bundle and input digests, driver, total cap including transfer and storage, shutdown deadline, maximum launch count, named teardown operator. |
| D19 and D28 | Schedule authority and exact control API method/path pairs if the owner approves a Worker-managed sweep. Until then the Worker policy stays closed. |
| D27 | Separate approval for automatic enrollment. First commissioning keeps enrollment explicit and one-use. |

Before owner approval, run the rehearsal below. Review the existing private input templates in `native/cloud/operator.ts`. The dry-run admission ledger uses fictional XTS micro-units. Its synthetic caps give no authority to spend. The code has no provider endpoint, token or hosted schedule.

## The procedure is code

`native/cloud/commission.ts` holds the order, the pass conditions and the stop rules. A real run and a rehearsal use the same code.

| Step | Passes when |
| --- | --- |
| Approval | Every owner approval is in the plan, a launch is left, the shutdown time lies ahead, the worst-case cost fits the approved total, and nothing with this run's tag exists yet |
| Launch | The provider confirms the machine, it runs, and the independent inventory lists exactly one |
| Posture | The proxy, metadata, user and capability checks pass, measured on the node |
| Enrolment | The node reports the approved bundle, another bundle is refused, the code works once, and the GPU and driver are the approved ones |
| Preview, final | The released bytes have the published digest and match the CPU reference, there is one accepted result with a valid receipt, and it ran on the GPU. The final's first completion reply is lost on purpose. |
| Accounting | A job that needs one millisecond more than the tenant has left is refused, and one that fits exactly is accepted |
| Cancellation | The running job stops, publishes nothing and is not run again |
| Teardown | The identity is revoked and the provider confirms that the machine and its disks are gone |
| Reconciliation | An inventory read with another credential is empty, the old identity is refused, and it ended in time |

The first failed step skips to teardown. Teardown and reconciliation run after any create request, answered or not. A failed revoke does not stop the deletion. If anything may be left, the record names it, or says **unknown** when the inventory cannot be read. Delete those by hand at once.

## Rehearse it

No approval, account or money is needed. Run both, on Linux with Node 22:

```bash
node --import tsx native/cloud/testing/rehearsal.ts first
```

```bash
node --import tsx native/cloud/testing/rehearsal.ts second
```

Expected, in about 20 seconds each: exit code 0, `"outcome": "rehearsed"`, `"leftovers": []`, and six entries under `notMeasured`. Those six are what only a real node can show: the live posture, the GPU and driver, both renders on the GPU, memory and timings, and the bill.

The provider, prices and boot readings are made up. The Worker, agent, renderer, receipts and accounting are the real code in local emulation, on a CPU. **A rehearsal closes no commissioning requirement.** `native/cloud/commission.test.ts` runs it in CI with one thing broken at a time.

## What a real run still needs

1. Every record in the table above.
2. An adapter for the chosen provider: create, check, delete. `providerApi` in `native/cloud/egress.ts` limits it to the approved host and paths. It is written after D2a and D28 name them.
3. A `Site` for the real node, in place of the rehearsal's. It starts the node with `bootstrap.sh`, reads the posture from the node, and admits jobs through an approved environment (D17a). The fleet routes answer only in the test environment until then.
4. The proxy on the node (#448), so that the posture can pass.
5. A GPU renderer (#446, after D5). Without one, the run stops at the preview with "it ran on the GPU" failed. That is correct: CPU work on a GPU machine is CPU evidence.
6. A second, read-only provider credential for the inventory, held by the operator.

A real run that passes ends as `needs-owner-review`, never as approved. Fill in the private record from `native/cloud/operator.ts` with cold and warm times, peak memory, boot image and driver. Reconcile the bill when it arrives. Then keep dispatch off until the owner has reviewed it.

## The second provider (#456)

Start only after the first provider has passed and D2a, D2b and D28 are recorded again for the second.

1. Fill in the criteria and subprocessor records before opening the account.
2. Write one new adapter. Change nothing else. `native/cloud/testing/second-provider.ts` shows the size of it: a made-up provider that answers over HTTP, starts and deletes late, counts its lifetime in minutes and leaves disks behind.
3. Run the same procedure with the bundle digest that passed on the first provider.
4. Compare the two records. Step names, checks and results must be equal. The test does this for the two made-up providers.
5. List every change outside the adapter, or state that there were none. That list is the portability finding.

The rehearsal has already produced one: the provider interface could not wait for an answer, so no real HTTP provider could have implemented it. That is fixed.

## Boundaries demonstrated in the offline rehearsal

- A synthetic timer stops a fake instance independently of the controller. The scheduled sweep works with neither provisioning nor the agent present.
- In a restored lease view, orphaned tagged resources are reclaimed while live, standing and untagged resources survive. An unavailable lease view blocks deletion. Each fixture action produces a structured receipt.
- The synthetic budget reserves provider cost, storage and operations. It checks UTC day/month periods, concurrent capacity and maximum lifetime. Full holds are conservatively counted in each intersecting period. Closing node capacity leaves the cost hold in place for reconciliation.
- The real provider adapter, egress approval, lease consistency across systems and second-provider commissioning remain owner-gated.
