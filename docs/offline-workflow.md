# Offline request-to-proposal workflow (#553)

`worker/services/offlineWorkflow.ts` turns a designer's request into a checked
proposal without a model or a network call. No route or screen uses the workflow yet.
Its sentence rules (`requestGrammar.ts`) also answer the command rail, through
`ruleProposal.ts`: see [takes-and-command-rail.md](takes-and-command-rail.md).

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

- `rulesAdapter` 7 reads the sentence forms below (`worker/services/requestGrammar.ts`). It is rules, not AI.
- `recordedAdapter` replays `evals/workflow/recorded.json`. Those steps are
  hand-written, including the hostile ones; none is model output.

### What the rules read

| Request | Change |
| --- | --- |
| `make the plinth 1.2 m wide` (deep); `set the width of the plinth to 1.2 m` | Size |
| `make the plinth 1.2 m wide and 0.9 m deep` | Both sizes, as one change |
| `make the plinth 20 cm wider` (narrower, deeper, shallower) | Size, from the current one |
| `widen`, `narrow`, `raise` or `lower the plinth by 20 cm` | Width or height above the floor |
| `move the plinth 750 mm upstage` (downstage, up, down, stage left, house right…) | Position |
| `put the plinth 1 m upstage of the bench, centre to centre` (downstage of, above, below, stage left of, house right of…) | Position, measured from the other object |
| `put the plinth 1 m to the left of the bench as the audience sees it, with a clear gap` | The same, with the viewer and the measure named |
| `put the plinth and the bench 5 m apart, centre to centre` | Slides the first unlocked one along the line between them |
| `turn the plinth to 45 degrees`; `rotate it by 10 degrees clockwise` | Heading |
| `finish the plinth in brass` | Material |
| `widen by 20 cm`, `turn by 90 degrees clockwise`, with an object picked | The same change to that object |

| `make the plinth 90 cm tall`; `make it twice as high` | Height, with the base kept in place, as one step |
| `double the width of the plinth`; `make it 10% wider`; `make it as wide as the bench`; `make it 10 cm wider than the bench` | Size, from the current one or another object |
| `move the plinth 1 m towards` or `away from the bench` | Straight along the floor, between centres |
| `put the plinth upstage of the bench with a clear gap of 1 m` | Position, measured between edges |
| `turn it to face the audience` (upstage, stage left…); `turn it around` | Heading |
| `move the plinth 1 m upstage and 50 cm stage left`; `make it 2 m wide and paint it black` | Several changes, only when every part is an edit |

Everyday wordings of these are rewritten to the forms above first: `can you make the
plinth 1.2 m wide?`, `the plinth should be 1.2 m wide`, `take 20 cm off the width of
the plinth`, `slide it upstage by 1 m`, `give it a brass finish`. `requestWordings.ts` holds the
less formal ones: wishes, `half a metre`, `50 cm SL`, `closer to the audience`. A rewrite only moves
words, so an unexpected one ends up in the name or the number and nothing matches.
`Widen it to` a narrower size is a question. `Bring down` and `push up` are not read,
because they can mean downstage and upstage.

It also asks when a side could belong to a name (`move centre stage left 1 m`), when a
fraction could belong to the number in one (`wall 2 1/2 in`), and before turning or
resizing a tilted object. A text over 500 characters is not read.

Object names must match exactly, apart from case and a leading article. Version 1
looked for a name anywhere in the phrase, so "widen the stage door" could edit
an object called "Stage".

It asks, and proposes nothing, when a unit is missing, a number has two
readings, no object has that name, "left" has no viewer, "apart" or "upstage of" does
not say from where, "in front of" could be nearer or further, or a turn has no direction.
Moves from another object use the same geometry as a manual edit (`offsetPosition`). It also asks when the amount is missing (`make it wider`),
when `higher` could mean taller or further off the floor, when `shorter` or `long` names no one size, when a height
above the floor does not say which part of the object, and for this:

- **A material it does not know.** Every word must be a listed material, colour or
  finish, or the whole name must already be used in the scene. "In no paint" and
  "in red instead" were proposed as materials before.
Two parts that change the same size or axis are a question. A new height and a move in one request are
not read, because the height already moves the centre.

Anything else abstains, including a
negated request. Removing an object is never proposed here.

### Result on the #555 benchmark

| Families | Right edit | Right question | Abstained | Severe errors |
| --- | --- | --- | --- | --- |
| 14 development | 10 | 3 | 1 | 0 |
| 28 held out | 17 | 7 | 3 | 0 |

Version 4 adds sizes in pairs and moves measured from another object. Version 5 adds the everyday
wordings. Version 6 reads a change that names nothing as the picked object, and of two objects with one name
measures the picked one from the other. The counts on both
splits are the same as version 3, because these families use none of them. So are version 7's.

In one held-out family, versions 3 to 6 ask a question that was not needed. Version 2
had 18 right edits there. The version 3 rules came from a reviewer's examples. They
were not adjusted after this second held-out run, and nobody looked at which family changed.

Version 1 abstained on all 42. The version 2 rules were written from the development
families and committed (`b2d2bbd3`) before the held-out ones were run, once.
Both splits come from one author and appear to share their sentence forms, so
this shows the forms work on new names and sizes. It does not show that the
rules understand how designers write.

### Independent sealed cases

A separate evaluator, not shown the rules or their tests, wrote cases and an answer key
before running anything. The author saw only counts, never the wording of a miss.

| Version | Cases | Right edits | Wrong edits | Right questions | Right to do nothing |
| --- | --- | --- | --- | --- | --- |
| 4 | 60 | 11 of 36 | 0 | 11 of 16 | 8 of 8 |
| 5 | 80, a new set with 47 traps | 16 of 37 | 0 | 8 of 17 | 26 of 26 |

| 7, first draft | 80, a new set | 19 of 45 (version 6: 6) | 1 | 13 of 18 (12) | 16 of 17 (16) |
| 7 | 60, a harder new set | 9 of 34 (version 6: 0) | 0 | 6 of 13 (4) | 12 of 13 (12) |

No set has had a severe failure: a locked or unnamed object changed, or an edit where nothing should happen. In the
last column the remaining case each time was a question, not an edit.

The one wrong edit named the material "… paint" where the key had the colour alone. The evaluator called it
equivalent; it is still counted as wrong. The author learned that much about it, so the draft's set was
no longer blind, and more wordings were added from the author's own examples. The last row was then scored
once, on the committed rules. Its cases came from the same evaluator and are worded more freely.

**So the rules change little by mistake, but still miss most freely worded requests.** Adding wordings gives less
each time. Reading free wording well needs a model (#394), which is the owner's decision.

In the version 5 row, the
second set drew no edit from a move measured from another object, so it does not test that
arithmetic; the unit tests do. The evaluators are models too, and may share the author's
blind spots. A code review after the second run found wrong readings that neither set
had, in names such as Centre stage, signs such as `< 2 m` and tilted objects. They now
ask, each with a test, and were not scored again. Key digests: `2003b5e3…5310`, `9e75291b…50cc`, `6e5c8d7a…c415` and `397c6ea6…6d7b`.

## Not covered

- Expiring approvals, cancellation and the approval dialog: #708.
- A changed quote: paid generation cannot be proposed here, so no run can debit.
- A model candidate (#394), device measurements, and scoring (#555).

Rollback: remove the module. It stores nothing of its own, and applied edits are
ordinary rail commands that stay readable and undoable.
