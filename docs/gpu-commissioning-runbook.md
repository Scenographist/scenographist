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

Before owner approval, run `node --import tsx --test native/cloud/*.test.ts` locally and record fixture outputs. Review the existing private input templates in `native/cloud/operator.ts`. The dry-run admission ledger uses fictional XTS micro-units. Its synthetic caps give no authority to spend. The code has no provider endpoint, token or hosted schedule.

## Owner-approved sequence

1. Confirm the exact approved bundle and manifest digest, runtime self-check, deadline and provider maximum lifetime. Independently check the worker image, kernel and driver as host-controlled inputs. Confirm the proxy, direct egress refusal, metadata refusal and recipe privilege checks before enrollment.
2. Reserve the worst-case lifetime and usable transfer/storage budget. Confirm that the provider lifetime still applies with the controller stopped. Hand the operator an independent sweep plan, including explicit standing exemptions and a current lease and boot-hold view.
3. Use the first permitted launch for a device probe if the approval reserves it. Record the observed device, backend, driver, self-check and elapsed time. Stop if it selects CPU, the bundle or host differs, or the shutdown bound is unavailable. Record CPU fixture work separately.
4. When the approved node and validated input release are available, lease the pinned still and measure the 320 × 180 preview and 1280 × 720 final. Record source take, camera, artifact digests, storage sizes, device, cold and warm timing, transfer timing and peak VRAM. Compare released bytes off-node against the CPU reference, independently of the node's own manifest.
5. Verify a lost completion reply preserves one released result and one logical customer settlement. Keep infrastructure costs for failed attempts and idle time separate. For a film run, preserve the other 23 accepted frame digests when retrying frame 12.
6. Revoke the node, terminate and inspect for remaining disks, addresses and snapshots, and verify cleanup and any retention requirements. Run the independent scan again after the control record disappears. Record provider confirmation, residual billable resources, and the dated bill when it becomes available. Suspend further dispatch until reviewed.

## Boundaries demonstrated in the offline rehearsal

- A synthetic timer stops a fake instance independently of the controller. The scheduled sweep works with neither provisioning nor the agent present.
- In a restored lease view, orphaned tagged resources are reclaimed while live, standing and untagged resources survive. An unavailable lease view blocks deletion. Each fixture action produces a structured receipt.
- The synthetic budget reserves provider cost, storage and operations. It checks UTC day/month periods, concurrent capacity and maximum lifetime. Full holds are conservatively counted in each intersecting period. Closing node capacity leaves the cost hold in place for reconciliation.
- The real provider read/write adapter, egress approval, lease consistency across systems, admin telemetry persistence and second-provider commissioning remain owner-gated.
