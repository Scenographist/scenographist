# Qualification levels L0–L5

This is where Scenographist intelligence stands against the owner's qualification thresholds of 2026-12-23 (SCENO-INT-33, #613). **No level is met.** Synthetic tests show that a mechanism works. They never count towards a level.

The [reconciliation tracker](research-reconciliation.md) uses the labels L0–L5 for roadmap phases. Those are different definitions, and a row there says nothing about a level here.

State at `main` `6a23bf2da69f6c47c258d653609350bf5d2e8c6d`.

| Level | Requirement | State | What is missing |
| --- | --- | --- | --- |
| L0 | Reconciled provenance | Partly | 65 historical evidence rows are unresolved, and 20 referenced resources have no original catalogue row. |
| L0 | Rights staging | Staged, none verified | All 162 catalogue IDs are staged with every use denied. No rights have been independently verified. |
| L0 | Independently verified restore | Not done | Restore has run only on emulated storage. It needs the owner to provision the private database and bucket, then someone else to check a restore. |
| L1 | At least 90% supported-symbol coverage | Measured once, not accepted | See below. "Supported symbol" needs an agreed definition and an independent check. |
| L1 | Grounded retrieval | Not measured | No corpus has verified retrieval rights, and no retrieval evaluation has run. |
| L1 | Stale-revision refusal | Synthetic only | [generation-sync.md](generation-sync.md) refuses a wrong or stale revision in tests. No real generation has been installed. |
| L2 | 50 independently verified real tasks | 0 of 50 | No admitted model, runtime or task set. |
| L2 | At least 85% routine success; 100% human review and provenance; no mandatory check bypassed; no critical regression | Not measured | Needs the 50 tasks. |
| L3 | After L2: at least 90% of routine fixes, 85% of isolated feature, CI and numerical tasks, 80% of cross-file tasks, 100% security and provenance | Not measured | [Scorecards](specialists.md) can compute the class rates from sealed runs. There are no real runs. |
| L3 | Comparable baselines | Not available | Needs an owner-approved baseline. A commercial one costs money. |
| L4 | Multi-specialist completion, cross-domain integration, no unauthorized action | Not measured | [Team rules](team.md) are tested with synthetic agents only. |
| L4 | Owner-approved budgets and thresholds | Not approved | Owner decision. |
| L5 | Repeated improvement on fresh sealed tasks, no critical regression | Not measured | Needs L2 to L4 and several real rounds. |
| L5 | Independently admitted verified repairs, revocation-aware recovery | Synthetic only | No real repair has been admitted. |

The research counts are those of the private readback recorded in [research-reconciliation.md](research-reconciliation.md). They were not read again for this record.

## The L1 symbol measurement

The [repository graph](repo-graph.md) at the commit above has 1,092 files, 8,313 symbols and one unknown: a dynamic import without a literal name.

To check it another way, a plain text scan looked for declarations at the start of a line in the same files:

| Language | Declarations found | In the graph |
| --- | ---: | ---: |
| TypeScript | 7,942 | 7,942 |
| Python | 44 | 44 |

This covers top-level declarations under `client`, `worker`, `native`, `gpu`, `shared` and `migrations`. It leaves out nested functions, class members, SQL, other languages, and code elsewhere such as `scripts/` and `intelligence-worker/`. The same session that wrote this record ran both, so it is not independent evidence.

## Changing a row

A row changes only with a linked receipt that names the exact commit, comes from someone other than the producer, and was accepted in review. Model downloads, training, paid calls and provisioning each need the owner's separate approval first.
