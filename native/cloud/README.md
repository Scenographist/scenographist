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
