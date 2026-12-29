# Qualification levels L0–L5

This is where Scenographist intelligence stands against the owner's qualification thresholds of 2026-12-23 (SCENO-INT-33, #613). **No level is met.** Synthetic tests show that a mechanism works. They never count towards a level.

The [reconciliation tracker](research-reconciliation.md) uses the labels L0–L5 for roadmap phases. Those are different definitions, and a row there says nothing about a level here.

State at `main` `6a23bf2da69f6c47c258d653609350bf5d2e8c6d`.

| Level | Requirement | State | What is missing |
| --- | --- | --- | --- |
| L0 | Reconciled provenance | Partly | 65 historical evidence rows are unresolved, and 20 referenced resources have no original catalogue row. |
| L0 | Rights staging | Staged, none verified | All 162 catalogue IDs are staged with every use denied. No rights have been independently verified. |
| L0 | Independently verified restore | Not done | Restore has run only on emulated storage. It needs the owner to provision the private database and bucket, then someone else to check a restore. |
| L1 | At least 90% supported-symbol coverage | Measured, not accepted | See below. The owner has to approve the definition. |
| L1 | Pinned dependency index | Measured, not accepted | See below. Section 10 sets no number. |
| L1 | Grounded retrieval | Not measured | No corpus has verified retrieval rights, and no retrieval evaluation has run. |
| L1 | Stale-revision refusal | Synthetic only | [generation-sync.md](generation-sync.md) refuses a wrong or stale revision in tests. No real generation has been installed. |
| L2 | 50 independently verified real tasks | 0 of 50 | No admitted model, runtime or task set. |
| L2 | Nine supervised gates preserved | Not checked | The gates are named only in the original specification. |
| L2 | At least 85% routine success; 100% human review and provenance; no mandatory check bypassed; no critical regression | Not measured | Needs the 50 tasks. |
| L3 | After L2: at least 90% of routine fixes, 85% of isolated feature, CI and numerical tasks, 80% of cross-file tasks, 100% security and provenance | Not measured | [Scorecards](specialists.md) can compute the class rates from sealed runs. There are no real runs. |
| L3 | Comparable commercial baseline | Not available | Needs the owner's approval, and costs money. |
| L3 | Bounded authority and independent approval | Synthetic only | [Team rules](team.md) and [admission](admission.md) are tested without a real model. |
| L4 | Multi-specialist completion, cross-domain integration, no unauthorized action | Not measured | [Team rules](team.md) are tested with synthetic agents only. |
| L4 | Owner-approved budgets and thresholds | Not approved | Owner decision. |
| L5 | Repeated improvement on fresh sealed tasks, no critical regression | Not measured | Needs L2 to L4 and several real rounds. |
| L5 | Independently admitted verified repairs, revocation-aware recovery | Synthetic only | No real repair has been admitted. |

The research counts are those of the private readback recorded in [research-reconciliation.md](research-reconciliation.md). They were not read again for this record.

## The L1 measurements

At `main` `a182cc46541ea7843041fdb375f8bb75e189850f`, on 25 December 2026:

| Index | Counted again with | Listed |
| --- | --- | ---: |
| Symbols: TypeScript, JavaScript | Babel | 13,691 of 13,691 |
| Symbols: Python | Compiled bytecode | 1,148 of 1,148 |
| Symbols: SQL | SQLite | 243 of 243 |
| Dependencies: local imports from 1,088 files | esbuild's resolver | 4,030 of 4,030 |

The first three come from [symbol-coverage.md](symbol-coverage.md), which also defines what is counted. No file was unread. The dependency check was run by hand and isn't committed. esbuild leaves out type-only imports, and Python isn't covered. The graph also lists one import that it can't resolve, in a Worker test.

Another session than the index's author ran both. Neither is an accepted receipt.

## Checking the levels

[qualification-levels.json](qualification-levels.json) holds the same requirements, one row each, with its measure, the modules it needs and what blocks it. This table was split so that each threshold has its own row.

```bash
node scripts/intelligence/qualification-levels.mjs
```

It prints what each level lacks. [acceptance-manifest.json](acceptance-manifest.json) says the same for programs: for each level its dependencies, rates, trials, reviews, security gates, baseline, result and blockers. `--manifest` writes it, and `null` there means that nobody has set the value.

A requirement is met only by a receipt that:

- comes from real work. Made-up data is always refused;
- names this exact commit, hasn't expired, and was reviewed by someone other than its producer;
- was accepted by the owner, whose list of digests is a separate file;
- reaches the threshold and the number of trials.

A level also needs the level before it. That order is stated only for L3. For the others it is an assumption, and the owner can change it.

**Open questions.** Section 10 of the specification leaves some numbers and definitions out. Each such row asks its question, carries a proposal for the owner, and can't be met until the owner answers. The [programme register](programme-register.md) lists them all.

**When the owner answers**, clear the question and the proposal, put the number in `measure`, and write what was decided and where in `answer`. A row whose measure is `done` holds no number, so its answer must state it. The check can't tell whether the measure matches the answer, or notice a question that was cleared without one. Two rows were settled this way from what the owner had already said: L0-rights and L3-provenance.

**Source.** On 25 December 2026 the owner quoted section 10, and the rows were compared with it. That added the dependency index, the nine gates, bounded authority and independent approval, which were missing here. The document itself has still not been read by an agent.

The check trusts the names and digests it is given. It can't tell whether a reviewer is really someone else.

## Changing a row

A row changes only with a linked receipt that names the exact commit, comes from someone other than the producer, and was accepted in review. Model downloads, training, paid calls and provisioning each need the owner's separate approval first.
