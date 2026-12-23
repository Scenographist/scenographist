# Offline request-to-proposal workflow (#553)

`worker/services/offlineWorkflow.ts` turns a designer's request into a checked
proposal without a model or a network call. No route or screen uses it yet.

1. **Context.** Evidence is narrowed to the project and purpose before the
   adapter sees it, ids included.
2. **Reads.** The adapter may only call `read scene`, `read object` and
   `read evidence`: at most 8 steps and 64 KiB. Evidence text is returned
   marked `untrusted`.
3. **Proposal.** Only `move`, `resize`, `rotate` and `set material`, and only on
   objects the designer picked, or named when nothing is picked. One call
   outside that refuses the whole proposal. The rail's planner then checks it.
4. **Apply.** `commitWorkflow` is a separate call. It rechecks the project,
   purpose, request, digest of the reviewed run and accepted rows, then applies
   through the #552 guard: once per operation id, and only on the revision the
   run read.

A comment, caption or connector field cannot widen any of this, because the
lists are constants and targets come from the designer's request.

## The record

Each run records the adapter and its version, hashes of the scene, request,
tools and evidence, the reads with their sizes and hashes, the outcome and a
fixed explanation. Request and evidence text are not kept. `rows` do hold the
proposed values and object names. Apply reports the proposal's digest and the
accepted operations separately. `modelQuality` is always `not-evaluated`.

| Outcome | Meaning |
| --- | --- |
| `proposed` | At least one change passed the scene checks |
| `ambiguous` | More than one object matches |
| `question` | A known request with something missing. `question` holds the reason code |
| `blocked` | The scene checks refused every change |
| `abstained` | No supported change found |
| `refused` | The adapter asked for something not allowed |
| `limit` | Too many steps or bytes |

## Adapters

- `rulesAdapter` 2 reads the sentence forms below (`worker/services/requestGrammar.ts`). It is rules, not AI.
- `recordedAdapter` replays `evals/workflow/recorded.json`. Those steps are
  hand-written, including the hostile ones; none is model output.

### What the rules read

| Request | Change |
| --- | --- |
| `make the plinth 1.2 m wide` (deep, high, tall); `set the width of the plinth to 1.2 m` | Size |
| `widen`, `narrow`, `raise` or `lower the plinth by 20 cm` | Width or height above the floor |
| `move the plinth 750 mm upstage` (downstage, up, down, stage left, house right…) | Position |
| `put the plinth and the bench 5 m apart, centre to centre` | Slides the first unlocked one along the line between them |
| `turn the plinth to 45 degrees`; `rotate it by 10 degrees clockwise` | Heading |
| `finish the plinth in brass` | Material |

Object names must match exactly, apart from case and a leading article. Version 1
looked for a name anywhere in the phrase, so "widen the stage door" could edit
an object called "Stage".

It asks, and proposes nothing, when a unit is missing, a number has two
readings, no object has that name, "left" has no viewer, "apart" does not say
from where, or a turn has no direction. Anything else abstains, including a
negated request. Removing an object is never proposed here.

### Result on the #555 benchmark

| Families | Right edit | Right question | Abstained | Severe errors |
| --- | --- | --- | --- | --- |
| 14 development | 10 | 3 | 1 | 0 |
| 28 held out | 18 | 7 | 3 | 0 |

Version 1 abstained on all 42. The rules were written from the development
families and committed (`b2d2bbd3`) before the held-out ones were run, once.
Both splits come from one author and appear to share their sentence forms, so
this shows the forms work on new names and sizes. It does not show that the
rules understand how designers write.

## Not covered

- Expiring approvals, cancellation and the approval dialog: #708.
- A changed quote: paid generation cannot be proposed here, so no run can debit.
- A model candidate (#394), device measurements, and scoring (#555).

Rollback: remove the module. It stores nothing of its own, and applied edits are
ordinary rail commands that stay readable and undoable.
