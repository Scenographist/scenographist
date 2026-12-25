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
| `blocked` | The scene checks refused every change |
| `abstained` | No supported change found |
| `refused` | The adapter asked for something not allowed |
| `limit` | Too many steps or bytes |

## Adapters

- `rulesAdapter` understands `widen`, `narrow`, `raise` or `lower` `<object> by
  <n> <mm|cm|m>` and abstains from anything else. It is rules, not AI.
- `recordedAdapter` replays `evals/workflow/recorded.json`. Those steps are
  hand-written, including the hostile ones; none is model output.

## Not covered

- Expiring approvals, cancellation and the approval dialog: #708.
- A changed quote: paid generation cannot be proposed here, so no run can debit.
- A model candidate (#394), device measurements, and scoring (#555).

Rollback: remove the module. It stores nothing of its own, and applied edits are
ordinary rail commands that stay readable and undoable.
