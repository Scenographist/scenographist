# Research gap discovery and curriculum progression (SCENO-INT-37, #617)

`scripts/intelligence/curriculum.mjs` measures which capabilities an approved knowledge generation is missing on fresh tasks. It then routes each finding to a targeted request, moves a curriculum state one level at a time, and compares approved generations.

The "learner" is a knowledge generation from SCENO-INT-32 (#612), not a model. Nothing here trains, downloads or calls a model, and nothing touches the network. Requests are plans for people and approved agents to act on.

The module is deterministic, with no I/O, and never mutates its inputs. It reuses `freshTasks` from `memory.mjs`, so "fresh" means the same thing in both modules:
- the task was introduced after the generation's round;
- no entry the generation holds was learned from it.

## Contracts (v0, provisional; #583 owns the closed schemas)

### `sceno.intelligence.curriculum/v0`

| Field | Rules |
| --- | --- |
| `capabilities` | A list of `{ id, levels (1-5), requires: [{ capability, level }] }` |
| `mastery` | `{ threshold (0-1], minTasks ≥ 1 }` |
| `approvedSources` | Plain ids |

Refused: unknown fields, duplicate ids, unknown prerequisites, prerequisite levels out of range, and prerequisite cycles.

### Inputs

- **Tasks:** `{ id, capability, level, introducedRound }`.
- **Results:** `{ generation, task, passed, score }`. These come from sealed evaluation, SCENO-INT-29 (#609), once that lands.

### Outputs

- `sceno.intelligence.gap-report/v0`
- `sceno.intelligence.research-request/v0`
- `sceno.intelligence.generation-comparison/v0`

## Behaviour

### `discoverGaps`

Requires an approved generation. Each capability level gets one row with one of three statuses:

| Status | Condition |
| --- | --- |
| `unmeasured` | Fewer than `minTasks` fresh results, whatever the pass rate |
| `mastered` | Pass rate ≥ threshold |
| `gap` | Otherwise |

A level is `blockedBy` the level below it and by its capability's prerequisites until those are mastered.

Excluded, with reasons:
- contaminated tasks;
- stale tasks;
- tasks outside the curriculum.

A missing result keeps a level unmeasured and is reported.

### `routeResearch`

Produces one request per finding:

| Request | When | Content |
| --- | --- | --- |
| `research` | An unblocked gap | The failing tasks as evidence, and the curriculum's approved sources only |
| `fresh-tasks` | An unblocked, unmeasured level | How many tasks are needed |
| `wait` | A blocked level | The blockers |

Ordering:
- research first, then fresh tasks, then waits;
- within each kind, lower levels first;
- then the largest deficit first;
- then by capability id.

### `progress`

Moves the state at most one level per call:
- **Up:** when the next level is mastered and the prerequisites are held in the state given.
- **Down one:** when the held level is now a gap.

Unmeasured levels change nothing. A level is never skipped.

### `compareGenerations`

Requirements:
- two different approved generations;
- tasks that are fresh for **both** generations;
- a result from both on every task.

It reports, for each capability level, the pass rate of each generation and the change, plus the lists of improved and regressed tasks.

It makes no promotion decision; that is `evaluateLongitudinal` in #612.

## Tests

```bash
node --test scripts/intelligence/curriculum.test.mjs
```

There are 21 tests: 8 malformed-curriculum fixtures plus the gap, routing, progression, comparison and determinism cases. Fixtures:
- `fixtures/curriculum/curriculum.json`
- `fixtures/curriculum/measurements.json`
- `fixtures/curriculum/invalid.json`

**Mutation check.** Each of the following was disabled in turn, and the suite failed every time:
- the unmeasured rule;
- the approval check;
- prerequisite holding;
- demotion;
- cycle detection;
- freshness;
- both-sided freshness in comparisons;
- the same-generation refusal;
- approved-only sources.

## Limitations

- **Provisional contracts.** The v0 contracts are provisional. Results are trusted as given until #609 seals them.
- **Pass rate only.** Mastery is a pass-rate threshold with a minimum task count. There is no confidence interval, so a small `minTasks` can promote on luck.
- **Prerequisites are not rechecked.** Prerequisites gate advancement but do not demote dependants: a capability keeps its level if a prerequisite later regresses. The regression shows in the gap report as a block on higher levels.
- **Research requests are plans.** Approved source ids are not resolved or fetched here. Research reconciliation is SCENO-INT-33 (#613); admission of what research finds is SCENO-INT-35 (#615).
- **Synthetic fixtures.** The fixtures are synthetic.

## Failure handling and rollback

- Every refusal returns `problems` with a stable `code` and no partial result.
- Progression returns a new state with its `changes`. To undo it, keep the previous state.
- To remove the feature, revert the PR. It adds only this document, the module, its test and its fixtures. Nothing imports them.

VerifiedMemory's assess and compare methods source approved generations from
the active lineage and require a trusted evaluation receipt. Research requests
list the approved sources configured by the supervisor. They are review
inputs and perform no research or training themselves.
