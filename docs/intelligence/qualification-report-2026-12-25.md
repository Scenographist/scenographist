# Qualification report, 25 December 2026

**No level from L0 to L5 is met.** Most of the software exists. Not one task has been run by an approved real model, so there is no evidence yet of what any agent can do.

The [programme register](programme-register.md) holds the current state of all 32 requirements and is checked by a test. This page is a dated summary; a [later one](readiness-report-2026-12-27.md) is from 27 December. The session that wrote it also wrote part of the software, so it is not an independent qualification.

## Software and qualification are two different things

| Measure | Count of 32 |
| --- | ---: |
| Software exists | 25 |
| Software tested by a session other than its author, on made-up data or on this repository | 3 |
| Tested with an approved real model | 0 |
| Independently qualified | 0 |
| Needs an owner decision | 22 |
| Waits for something outside this repository | 28 |

Earlier counts said 24 decisions. Two were answered by the owner's own words, and the register names the source of each.

**Added on 26 December.** Reviewing agents that wrote none of the code attacked the software for #598, #602, #604, #609 and #611 to #617, and their findings were fixed. No person has reviewed it, and it ran on made-up data only. The counts above therefore stay as they are. Closing one of those issues says that its software is finished. It says nothing about a level.

## Level by level

| Level | What exists | What is missing before anyone can claim it |
| --- | --- | --- |
| L0 | Staging, provenance records and restore, tested on emulated storage | 65 evidence rows without a source, the private store, and a restore that someone else checks |
| L1 | Symbol index: 15,082 of 15,082. Import index: 4,030 of 4,030 | The owner's definition of a supported symbol, an accepted receipt, grounded retrieval on a corpus with verified rights, and a sealed test of stale revisions. **The two counts alone don't qualify L1.** |
| L2 | Task sets fixed before the first run, sealed grading, launcher for one approved runtime | An approved model and machine, 50 real tasks, people to write, run, grade and review them, and the names of the nine supervised gates |
| L3 | The same, by class of task | L2 first. Then the size of each class, and a commercial baseline, which costs money |
| L4 | Team limits, leases, independent review rules | L3 first. Then approved budgets and thresholds |
| L5 | Research loop, memory with withdrawal and expiry, comparison on fresh tasks | L2 to L4 first. Then several rounds, each on a new sealed set |

## What the owner has to supply

1. **The original specification**, or these parts of it: the nine supervised gates, the largest team, supported symbols and how they are counted, the number of trials, what a critical regression is, budgets, and the baseline. No agent could open the document. Only section 10 was quoted.
2. **Answers to the 22 open rows.** The register has a proposal for each.
3. **One model, one runtime and one machine**, each approved separately. Nothing has been downloaded.
4. **People** in separate roles: author, runner, grader and reviewer. The owner approves the set and takes no other part.
5. **The private store**, and someone to check a restore from it. Also someone, other than whoever made the first import, to run the [research import](research-reconciliation.md) on the seven original archives and compare its 162 IDs with the record.
6. **Numbers that have no default:** the six team limits, the research policy, how long an approval in the memory lasts, and whether reviewer keys expire.

## Commands

These check the software. They qualify nothing.

```bash
node --test scripts/intelligence/*.test.mjs
```

```bash
npm run test:intelligence
```

This one prints what each level lacks:

```bash
node scripts/intelligence/qualification-levels.mjs
```

With an approved model and machine, start with the [real-runtime check](runtime-verification.md), then the [real task sets](real-task-sets.md).
