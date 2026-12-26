# Research gap discovery and curriculum progression (SCENO-INT-37, #617)

`scripts/intelligence/curriculum.mjs` measures which capabilities an approved knowledge generation is missing on fresh tasks. It then routes each finding to a targeted request, moves a curriculum state one level at a time, and compares approved generations.

The "learner" is a knowledge generation from SCENO-INT-32 (#612), not a model. Nothing here trains, downloads or calls a model, and nothing touches the network. Requests are plans for people and approved agents to act on.

The module is deterministic, with no I/O, and never mutates its inputs. It reuses `freshTasks` from `memory.mjs`, so "fresh" means the same thing in both modules:
- the task was introduced after the generation's round;
- no entry the generation holds was learned from it.

## Contracts (provisional; #583 owns the closed schemas)

### `sceno.intelligence.curriculum/v1`

| Field | Rules |
| --- | --- |
| `capabilities` | A list of `{ id, levels (1-5), requires: [{ capability, level }] }` |
| `mastery` | `{ threshold (0-1], minTasks ≥ 1, minLowerBound }`. The last is above 0 and below the threshold |
| `approvedSources` | Plain ids |

A `v0` curriculum is refused, not upgraded, because it doesn't say how sure a promotion must be. **The owner chooses `minLowerBound`.** The fixture's 0.4 only suits its handful of made-up tasks; routing uses 0.70.

Refused: unknown fields, duplicate ids, unknown prerequisites, prerequisite levels out of range, and prerequisite cycles.

### Inputs

- **Tasks:** `{ id, capability, level, introducedRound }`.
- **Results:** `{ generation, task, passed, score }`. These come from sealed evaluation, SCENO-INT-29 (#609), once that lands.

### Outputs

- `sceno.intelligence.gap-report/v1`
- `sceno.intelligence.research-request/v0`
- `sceno.intelligence.generation-comparison/v0`

## Behaviour

### `discoverGaps`

Requires an approved generation. Each capability level gets one row with one of four statuses:

| Status | Condition |
| --- | --- |
| `unmeasured` | Fewer than `minTasks` fresh results, or a missing result that could still change the outcome |
| `mastered` | No result missing, pass rate ≥ threshold, and its Wilson 95% lower bound ≥ `minLowerBound` |
| `unconfirmed` | Pass rate ≥ threshold, but over too few tasks to rule out luck. 3 of 4 passes a 75% threshold with a lower bound of 0.30 |
| `gap` | Otherwise |

A level is `blockedBy` the level below it and by its capability's prerequisites until those are mastered.

Excluded, with reasons:
- contaminated tasks;
- stale tasks;
- tasks outside the curriculum.

The row lists fresh tasks without a result under `missing`. They could be failures, so a level with one is never mastered. It is a gap if even a pass on each of them would leave the rate under the threshold, and unmeasured otherwise.

### `routeResearch`

Produces one request per finding:

| Request | When | Content |
| --- | --- | --- |
| `research` | An unblocked gap | The failing tasks as evidence, and the curriculum's approved sources only |
| `fresh-tasks` | An unblocked, unmeasured or unconfirmed level | The fewest further tasks that could settle it, if all of them pass. `null` when no number would, `0` when results are `missing`: get those first |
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

Unmeasured and unconfirmed levels change nothing. A level is never skipped.

**Suspended:** when a prerequisite is no longer held, every capability that depends on it, directly or through another, is listed in `suspended` and can't move up. It keeps its level, because its own tasks still pass, and counts again once the prerequisite is regained. Whoever uses the state must not rely on a suspended capability.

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

- **Provisional contracts.** The contracts are provisional. Results are trusted as given until #609 seals them.
- **Repeated tries.** The bound covers one measurement. Measuring again until a level passes would still promote on luck; `VerifiedMemory` accepts each evaluation receipt once, but doesn't limit how many are made.
- **Tasks are treated as independent.** Several near-copies of one task make the bound look better than it is.
- **Research requests are plans.** Approved source ids are not resolved or fetched here. Research reconciliation is SCENO-INT-33 (#613); admission of what research finds is SCENO-INT-35 (#615).
- **Synthetic fixtures.** The fixtures are synthetic.

## Failure handling and rollback

- Every refusal returns `problems` with a stable `code` and no partial result.
- Progression returns a new state with its `changes`. To undo it, keep the previous state.
- To remove the feature, revert the PR. Only `verified-memory.mjs` imports the module.

VerifiedMemory's assess and compare methods source approved generations from
the active lineage and require a trusted evaluation receipt. Research requests
list the approved sources configured by the supervisor. They are review
inputs and perform no research or training themselves.
