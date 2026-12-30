# Offline Studio edit proposals

The command rail's **Manual preview** opens a typed editor for a width delta,
world X position, a left/right position relative to another object, or a move
[in a named direction](#moving-in-a-direction). A
designer chooses an explicit number notation (English, French, Turkish or
Arabic), enters units and reviews the original expression and the computed
before/after dimensions. An unknown observer, a missing unit or a number with
two readings (`1.200 mm` in Turkish or French) asks a specific question. Reference estimates cannot become approved dimensions through this
path. The existing inspector and free brief-to-breakdown remain available.

The owner-scoped route is `/api/scenes/:id/workspace-edit/{preview,apply,cancel,undo}`.
Preview stages only allowlisted geometry and always quotes zero credits. The
SceneGraph serializes all decisions with ordinary human edits. Apply checks
the approval, expiry, snapshot digest, exact revision and expected patch, then
runs the same full revision and geometry guard as manual edits. The bounded
scene operation log holds the original locale, supplied text, action, pinned
adapter/validator, digest and committed patch. A duplicate returns the committed
revision while its evidence is retained. Cancel consumes the uncommitted
preview. Undo writes a new compensating revision and refuses to overwrite
any intervening edit. Existing saved takes are untouched.

Previews expire after five minutes. At most 32 recent drafts are kept in the
scene Durable Object, with a maximum 24-hour decision replay window. A trimmed
receipt or missing authoritative operation history fails closed. There is no
new migration. This path does not implement collaborative merging or restore
arbitrary historical drafts. A strict whole-scene guard intentionally prefers a
recheck to applying an edit to a later revision.

An explicit `authoring-requirements/v1` setting exposes centre-to-centre
separation and minimum object width rules, with narrow rule IDs, requirements
and metre readouts. Both ordinary edits and typed proposals respect them.
Every proposed change is checked against all rules, including rules unrelated
to the targeted dimension. A missing dependent object is unknown and cannot
be used to pass a protected rule. These are analytic scene checks, not
regulatory or fabrication clearance.

## Moving in a direction

**Move in a direction** covers upstage, downstage, left, right, in front, behind,
up and down (#554). The distance starts at the object's present place or at
another object, either between centres or as the clear gap. `spatial-meaning.ts`
works out the world direction, so the sides are the ones in
[its table](spatial-meaning.md).

- It asks whose side when left, right, in front or behind is chosen without one.
- It asks for upstage, downstage or the object's own side when "in front" or
  "behind" is from the audience or performer.
- Only the chosen direction changes. The preview shows the centre distance in
  that direction before and after. A negative number means the other side.
- A blocked move lists its reasons and says that other values were not tried,
  because it can change two axes at once.

Undo on an older build still works, because it uses the saved inverse move. That
build refuses a new preview of this kind, and refuses to apply one still open.

## Changing a height

A new size keeps the object's lowest point in place: on the floor, on a riser, at a
sill or in the air. A position is the centre of the box, so a new height resizes and
moves the object in one step, and Undo restores both. The same goes for any size of a
tilted object that changes how far down it reaches. It only ever moves up or down. An
object lying on its side gets longer both ways along the floor.

An older build can't undo an edit like this if it was applied by this one, because it
expects a single operation. The scene history still can.

Every way to change one size uses this rule (`shared/resize.ts`): Guided, Field, the
size boxes of the Advanced inspector, the resize handle in 3D, the door and window
catalogue and this proposal. The offline request reader asks instead of proposing a
height, or any size of a tilted object, because it can carry only one operation. The
scene API's own `resize` still changes the size alone.

## When an edit is blocked

A blocked preview also says what would work (`shared/workspace-repairs.ts`).
Only the value the designer asked to change may move. No other object moves and
no requirement is relaxed.

| Answer | Meaning |
| --- | --- |
| Alternatives | The closest passing value on each side of the request, rounded outward to a whole millimetre where that passes |
| Conflict | Proved to the micrometre: no value inside the scene boundary meets the named requirements |
| No room | The object fits nowhere inside the boundary along this dimension |
| Keep current | The current value is the closest one that passes |
| In the way | Proved: every value inside the boundary meets one of the named objects or fails a named requirement |
| Other checks | The requirements can be met, but the closest values fail another check, such as a stair's steps. Values further away were not tried |
| Locked, unknown, not decided | Kept separate, and never shown as "impossible" |

A small plan (`conflict-plan.tsx`) shows the clash: the object now, as asked and
at the closest passing value, with a line along each centre distance that falls
short. Under it are the requirements still met at the value asked for.
Each state has its own line style and number, so none relies on colour. Turned
objects are drawn as the straight box around them. A change in height has no
plan, because it would not show.

A request in feet or inches is answered in feet and inches, to an eighth of an inch, or
in decimal inches in Arabic. If no eighth passes, the answer is in metres.

For a move in a direction, the value is the distance as it was asked for, between centres
or as a gap, and it stays on the side that was asked for. Every distance puts the object on
one straight line, and a centre distance falls short over one unbroken stretch of it, so
a requirement is passed there the same way as an object.

A size of a tilted object works the same way. Its base stays in place, so its centre moves
along one straight line as the size changes.

**What was checked** lists the request and each value that went through the whole guard,
with the id and wording of every requirement that refused it and what it needs and gets.
`tried` in the preview's reply holds the same with the objects involved. Values that the
search proved wrong are not listed one by one.

An object in the way is passed, not reported as the end. Overlap is tested between
straight boxes, so one object blocks one unbroken range of values, and the search
goes on from its edge. `worker/test/workspace-repairs.test.ts` compares the
answers with trying every 5 cm in random crowded scenes.

`constraint-diagnosis.ts` finds each value. The planner and full scene guard then
check it again, and refuse it if they disagree. Choosing one makes an ordinary
preview with its own approval, and the scene log records its evidence as
`checked-alternative` instead of `designer-supplied`. An older build can read
that log entry.

The default legacy command model now checks the same assistance policy as the
breakdown adapter before touching the binding. No hosted model, real first-party
ranker, paid quote, or inference activation is included. The authored suite
includes 48 combinations of eight intents, three response qualities and two
revision contexts, plus route tests for stale approvals, replay, cancellation,
ownership, frozen-take bytes, policy refusal and guarded undo. These are
deterministic product checks, not a blind or held-out model-quality study.

Verification on local Chromium: the 1440 × 900 and 390 × 844 cases inspected
dialog accessibility with axe, verified Tab order and native select values, and
used keyboard activation for preview, apply, compensation and dismissal. The
server readback was 2 m before approval, 2.2 m after approval and 2 m after undo.
The original frozen snapshot was byte-identical in the Worker replay test.

Rollback reads existing scene snapshots and log entries without the new
proposal endpoint. A pre-change Worker does not recognize the optional
`authoring-requirements/v1` setting during writes. Prefer a forward fix for a
scene that has opted into those rules, since silently stripping saved
requirements would allow edits that should be refused.
