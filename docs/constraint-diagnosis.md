# Constraint diagnosis (#556)

`shared/constraint-diagnosis.ts` says why a layout breaks its rules and which small changes would fix it. It is pure code. The Studio edit proposal uses it to offer [checked alternatives to a blocked edit](workspace-edit-proposals.md#when-an-edit-is-blocked), with the saved requirements from #708.

## Outcomes

| State | Meaning |
| --- | --- |
| `invalid` | The question is malformed: a minimum above its maximum, an unknown object, a locked object offered as a change |
| `unknown` | A rule needs a dimension nobody supplied. The result lists each one and the rules waiting for it |
| `feasible` | Every rule holds, or at least one rechecked repair exists |
| `infeasible` | Proved: no allowed change satisfies every rule. The result names the rules that conflict and the locked objects among them |
| `inconclusive` | The search budget ran out first. This is not a "no" |

Each rule result carries its rule ID, owning requirement, unit, required range, measured value and objects. Rules cover one size, the clear gap along an axis, the distance between centres, and staying between two planes.

## Repairs

The caller lists which values may change and how far. Locked objects can never be on that list, and no rule is ever relaxed.

- Repairs that change the fewest values come first. Each is returned with a recheck of **every** rule.
- `least: true` means no smaller movement of those values works. When several values change together, that is proved to within 1 mm.
- `undecided` counts combinations the budget did not finish. They are never presented as failures.
- `prepareRepair` runs before a commit. It rechecks the repair against the current scene and returns one batch, so one undo reverses it. It refuses if a changed value moved, a rule now fails, an object was locked, or the scene's own checks fail.

## Limits

- Lengths are whole micrometres. "Infeasible" is exact on that grid.
- Objects are axis-aligned boxes. A turned object's size reads as unknown.
- At most 32 rules and 6 changeable values. The budget counts search steps, not seconds, so results do not depend on the machine.
- `conflictMinimal: false` means the budget ended while narrowing the conflict, so the list may be longer than necessary.
- A distance rule whose minimum equals its maximum needs a whole-micrometre solution. Give it a small range instead.

## Results

Recorded 28 December 2026 on code `e0e71d1f`, with the test runner and a local Chromium build. All fixtures are
synthetic and written in the test files. No browser row was run on a deployed site.

| Case | Fixture | Expected | Observed |
| --- | --- | --- | --- |
| Missing dimension | Doorway, plinth without a width | `unknown`, naming the width and the rule | As expected |
| Inconsistent bounds, and eight other malformed inputs | Doorway | `invalid` with its own code | As expected, 9 of 9 |
| Search budget runs out | `constraint-diagnosis.test.ts` | `inconclusive`, never `infeasible` | As expected |
| Several repairs of the same size | Same file | Each listed with its own recheck | As expected |
| Locked object makes it impossible | Same file | `infeasible`, naming the lock and the rules | As expected |
| A new width that breaks another clearance | Same file | Not offered | As expected |
| Independent enumerator | 3,000 small generated problems | Same answer, same number of changes, and the same least movement where one change is enough | 3,000 of 3,000 |
| Changed dependency before commit | A rule's other object moved | Refused | As expected |
| One undoable edit | Real scene route in the Worker tests | One batch, stale one refused | As expected |
| Blocked Studio edit against trying every 5 cm | 120 crowded scenes | No closer passing value missed | As expected |
| Size of a tilted object against trying every 5 cm | 90 scenes | Same | As expected |
| Preview, alternative, Apply and Undo | Two plinths, 1440 × 900 and 390 × 844, Chromium | Saved once, undone once | As expected |

**Not run:** a practitioner's review, a real project's rules, a deployed build, a phone or a screen reader.

## Rollback

Remove the module and its test. Nothing is stored, so saved scenes are unaffected.
