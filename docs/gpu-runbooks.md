# Fleet runbooks: deploy, enrol, roll back, accept

**Nothing here has run on a GPU, a rented machine or a deployed service.** Part 1 has run in local emulation. Parts 2 to 5 wait for the owner decisions named in each. Read [the commissioning runbook](gpu-commissioning-runbook.md) for the rental itself and [the decision register](gpu-decision-register.md) for what is open.

Operator actions such as `pool.pause` and `release.approve` exist as audited service functions, but no route or button calls them yet. Parts 3 and 4 cannot be carried out until the #130 action list is recorded and that route is added.

Keep account IDs, links, prices and codes out of the repository and the tracker.

## 1. Software check (no approval needed)

Run from the repository on Linux with Node 22 and `util-linux`.

```bash
npm run check && npx tsc -p tsconfig.native.json
```

Expected: no type errors and exit code 0.

```bash
npx vitest run worker/test/fleet-*.test.ts
```

Expected: every test passes. This covers leases, enrolment, limits, receipts and operator actions.

```bash
node --import tsx --test native/agent/*.test.ts native/cloud/*.test.ts native/render/still-agent.test.ts
```

Expected: `# fail 0`. It includes these injected failures, each against the real Worker in local emulation:

| Failure | What must happen |
|---|---|
| Worker crash | The recipe ends with the agent. Another node finishes the job once. |
| Lost lease | The first node stops and its late result is refused. |
| Duplicate messages | One attempt, one result, one valid receipt. |
| Network interruption | Each kind of request fails once, before or after arriving. One result. |
| Corrupted artifact | The upload is refused and the retry delivers the right bytes. |
| Revoked identity | The running node stops, publishes nothing and cannot return. |
| Partial upload | Refused. A result naming a missing file releases nothing. |
| Cancellation while running | The recipe stops. Nobody runs the job again. |
| Budget violation | Too much device time is refused at admission. Time, disk, memory, process and processor limits stop the recipe. |
| Full disk | The attempt fails with the reason. The agent keeps working. |
| Lost renewal reply | The node carries on with the credential it chose. |
| Changed bundle | The node does not start. |
| Invalid capabilities | An unapproved install cannot enrol. A simulated GPU gets no GPU job, also when it renames itself. |

`adversarial.test.ts` runs a hostile recipe, a half-broken sandbox, forged bundles and forged results. `worker/test/fleet-adversarial.test.ts` runs lying nodes, races at one storage call, and 12 nodes for three customers in random order.

The overrun tests in `limits.test.ts` need root, or `sudo` without a password. Elsewhere they are reported as skipped, which is not a pass.

If the kernel refuses user namespaces, the isolation tests show the agent refusing to start. That passes the test, but such a machine cannot be a node.

## 2. Deploy the control plane to a non-production environment

Needs D17a and D17b. The fleet routes return 404 outside the test environment. Opening them is a code change to `requireLocalFleet` in `worker/services/fleet/registry.ts`, for review once D17a names the environment.

1. Back up the database and rehearse the restore with [the restore rehearsal](project-restore-rehearsal.md) and [the recovery drills](recovery-drills.md).
2. Apply the migrations in order. `0044_fleet_control.sql`, `0045_fleet_receipts.sql` and `0046_fleet_keys_and_shares.sql` add tables, columns and triggers and rewrite no rows. 0044 also makes a request ID unique per tenant, so it stops if old fixture rows repeat one. Existing quotas get a device-time cap of 0, which refuses all work until someone sets one.
3. Deploy with every pool paused (`dispatch_enabled = 0`).
4. Check that an ordinary account gets 403 from `/api/admin/fleet`, and that `/api/fleet/v1/claim` without a credential gets 401.

Expected: the Fleet page shows the pool as paused with no nodes.

## 3. Approve a bundle and enrol a node

Needs D10b, D12 and D24 for the bundle, and D2b for a rented machine.

1. [Build the bundle](worker-bundle.md), then review it on a machine that did not build it:

   ```bash
   node --import tsx native/cloud/bundle-review.ts bundle.tar signature.json
   ```

   Expected: `"state": "approvable"`, no findings, exit code 0. Today every bundle ends in `quarantined`, because no release key is trusted. Never add a key to `TRUSTED_KEYS` to get past this without D12.
2. Approve the `bundleSha256` the review printed (`release.approve`). Withdrawing it later is final. The service does not check that a review passed, so paste the value from that output only.
3. On the node, [`bootstrap.sh`](../native/cloud/bootstrap.sh) unpacks the bundle; `bin/agent` in that folder starts the agent. Check the configuration, which must contain `"recipeIsolation": "required"` and a [`recipeCgroup`](fleet-boot-posture.md#limits-on-a-recipe):

   ```bash
   bin/agent --config /etc/scenographist/agent.json --check
   ```

   Expected: `"ok":true`.

   ```bash
   bin/agent --config /etc/scenographist/agent.json --probe
   ```

   Expected: `"isolation":{"isolated":true,"failures":[]}`, the approved `runtimeDigest`, `"limits":{"enforced":true,"failures":[]}`, and the GPU model and driver by name. Exit code 1 means recipes cannot be isolated or a limit did not hold. Stop.
4. Issue one enrolment code for this pool and this kind of device (`device_class`). It works once. Without a kind, the node may do CPU work only.
5. Start the agent with the code in its environment, never as an argument:

   ```bash
   SCENOGRAPHIST_ENROLLMENT_CODE="$(cat /run/scenographist/code)" bin/agent --config /etc/scenographist/agent.json --run
   ```

   Expected: `agent started` with a node ID. On a rented machine, expect a refusal until the proxy checks in `docs/fleet-boot-posture.md` are measured. Do not switch the check off.
6. Delete the code file. Resume the pool only when the node shows as fresh and its device class is right. A software device must show as **simulated**.

The agent renews its credential about half way through each day, between jobs. A node that stays off for longer than a day must be enrolled again.

## 4. Roll back

Use the first row that applies. Each action is audited, and repeating it with the same operation ID changes nothing.

| Situation | Action | Expected |
|---|---|---|
| Unsure what is wrong | `pool.pause` | No new leases. Running work finishes. |
| One node misbehaves | `node.drain`, then `node.revoke` if it may be compromised | After a revoke, the node's next request gets 401 and its job goes to another node. |
| A signing key is lost or known to someone else | `key.revoke` with the name of the key, then [the other steps](worker-bundle.md) | Every bundle only that key signed is withdrawn, its jobs are queued again and its nodes get 401. |
| A bundle is bad | `release.withdraw` | Its leases end and nothing new enrols with it. The previous digest still works if it is approved. |
| A job keeps failing | `job.cancel`, or fix the cause and `job.requeue` | A requeued job gets a new set of attempts if its tenant has device time. |
| The Worker release is bad | Pause every pool, then redeploy the previous Worker | The earlier Worker ignores the new columns. Leave migrations 0044 to 0046 in place. |

A rented machine must still be deleted at the provider. Follow step 6 of the commissioning runbook and check for leftover disks, addresses and snapshots.

## 5. Accept a GPU run

Needs D2b and a renderer from #446. Without that renderer, a GPU machine only gives CPU evidence.

1. Record the date, operator, GPU model, driver and memory: `nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv`.
2. Lease `render.still@1` for the preview (320 × 180) and the final (1280 × 720) from the frozen take, with one lost completion reply.
3. On another machine, compare the published bytes with the CPU reference (`native/render/compare.ts`).
4. Accept only if every row holds:

| Check | Pass |
|---|---|
| `outputBackendRecord(...).deviceExecution` | `true`. A fallback, software or virtual device gives `false`. |
| Silhouette overlap | at least 0.98 |
| Mask difference outside a 1-pixel edge | at most 0.1% |
| Mean colour difference inside materials | at most 2 levels |
| Accepted results after the lost reply | exactly 1, with a valid receipt |
| Peak GPU memory, cold and warm times | recorded |
| Leftover provider resources after teardown | none |

Do not change a limit after seeing a result. The service labels a GPU result `unqualified-gpu-report`. Only this comparison and the owner's review turn it into GPU evidence.
