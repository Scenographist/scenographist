# Takes and command rail

Design reconciliation notes for Takes and the command rail. The wider record is `docs/design-reconciliation.md`.

## State of the design (2026-12-08)

Takes now show which action is running on which take, disable every row action
until it settles, and on failure name the action, the take and the server's
reason with Retry and Dismiss. Rename stays open with the typed name until the
server accepts it; an empty name is refused before any request. Copy link
reports success only after the clipboard write resolves and otherwise leaves a
selectable link. Tree rows are keyboard-focusable (↑ ↓ move the focused take),
the first take of a branch names its parent, and Approve on the approved take is
off with a visible reason. Current names the take last saved or restored, not the
state of the working scene: when the two differ, or cannot be compared, the
current row says so, and Restore and Branch on any take ask before replacing the
scene, with the choice to save the working scene as a take first (#846). Restore
on the current take is off only while they match. Every restore and branch from
the panel carries the scene revision it was chosen for, and the server refuses it
(409) if the scene has changed since. Both are off, with the reason, while an
edit made here is not saved. Afterwards the panel names the take the scene now is
and offers Go back to the take that was current, or to the one just saved; that
is a restore like any other. The contact sheet
shows Current/Approved on tiles, a selected count, Clear and an explicit Compare
selected that explains why it is off; Compare has compact A/B pickers, a
difference count, an overlay colour legend and Home/End on the wipe.

`POST /api/takes/:id/scene` with `{ requestId, title }` starts a separate scene
from a take, in the same project. The take and its scene are only read. The new
scene starts at revision 0 with the take's content as its Take 1; its files are
referenced, not copied. It does not get review links, comments, the approval,
sessions, saved viewpoints, jobs, export or CAD history, or the brief. A world that was
still being generated when the take was saved is not shown as generating in the
new scene. The request uses the receipt of `docs/free-scene-creation.md`: the same
`requestId` returns the same scene, even after the take's own scene is deleted, a changed request is refused (409), and
`GET /api/scene-creations/:requestId` answers after a lost reply. A take that
breaks today's scene rules or limits is refused (422) and nothing is written.
Separate design… on a take's row asks for it. It says that this scene does not
change and what is not carried over, then offers to open the new scene; it never
opens it by itself. One request id is kept in the tab (`separate-design:<take id>`)
until the server answers, so trying again after a lost reply, a closed panel or a
reload gives the same scene. After a refusal of a first try the name can be changed
and a new request sent. After a try without an answer only a 400, 409 or 422 settles it:
a pause, a limit or an ended session says nothing about the earlier try. A 409 can also mean that the scene was made and has been
deleted since, so only the server's sentence is shown for it.

Compare… on a take's row opens it against the current take, and the current take
against the scene as it is now. Either side can be changed, and the contact sheet
still picks two takes. "The scene as it is now" is the document on screen, with
edits that are not saved yet, and is compared in the browser; components and
sightlines need two takes. The plan draws outlines in place: the first side dashed,
the second filled, and an arrow with the distance for a piece that moved across the
floor. Moves and sizes under 5 cm are not listed, so "Only … differ" and "Nothing
differs" are said only when the two documents are otherwise equal. A change to the
scene's own size is said in the sentence and listed first, and a new name of the
scene is said there too.

History lists what `GET /api/scenes/:id/ops` still holds: at most the last 100
changes, fewer when they are large. It says where the list starts. Rows that only
set the Current and Approved marks are left out, and "Saved as Take N" stands beside
a change only when that take was saved at that revision. A take saved at a left-out
row stands beside the change before it, with its own revision. A restore names its
take only when the mark after it moved nothing but Current. It does not say which
session or person made a change.

The command rail pickers move with ↑ ↓ and pick with Enter; Escape closes a
picker, then cancels planning (a late response is ignored), then clears the card.
A failed propose keeps the text and the previous card (labelled as kept) and
offers Retry with the same body; Apply always sends the instruction that produced
the card. The card counts the selection, labels free local edits against
credit-priced regeneration and explains the dashed ghosts. A rail console row
opens the take it saved, and its undo says it reverts only that command.

In the Studio both rails ask, apply and reject in a [session](sessions.md#in-the-studio), which reads requests by the same
rules and keeps the text and the proposal. The routes below stay for paid work (#1474); the Studio does not send to them now.

How a request is read (`POST /api/scenes/:id/commands/propose`):

- Fixed rules read it first (`worker/services/ruleProposal.ts`; the forms are in
  [offline-workflow.md](offline-workflow.md)). They call no model, and propose
  only free changes to one existing object. The answer says `reader: "rules"`.
- With no rows, `reason` is a fixed code and `message` is the sentence to show:
  one question, or `not-read` with what can be asked. `examples` then holds up
  to three requests on this scene's own objects, each checked to work now.
- `mentions` are objects picked in the text, or the answer to "which one?".
  `selection` is what is selected in the Studio. It decides what "it" means and
  which of two objects with one name. It never overrides an exact name, and
  `mentions` outrank it.
- When objects share a name and picking one cannot settle the request, `reason`
  is `same-name` and the sentence says to rename one, not the same choice again.
- A model is asked only for a request the rules do not read, and only where a
  model may run. None may today (`assistanceModels.ts`).
- The rail sends `selection` in both workspaces, and shows `message` with up to
  three `examples`. An example only fills the field; the person sends it. The
  field says what can be read while it is empty and in use.
- An answer to "which one?" sends the same request again with every answer so far
  in `mentions`, whatever is in the field by then, so a sentence with two unclear
  names ends. While that request is still open, a corrected sentence keeps the
  answers too, for the names that are still in it, unless the selection has changed
  or another object of the same name was picked with @. Reject and Close forget them.
  An object that was chosen is not offered again. Objects that share a
  name are told apart by where they stand ("Column · x 2.0 m").
- The text stays in the field until its own request is applied. A cost is shown
  only beside work that has one.

How a waiting proposal is checked again (`POST /api/scenes/:id/commands/recheck`,
`worker/services/proposalRecheck.ts`). It saves nothing and calls no model. A
[session](sessions.md#when-the-scene-changed) checks its waiting proposal with it when it is opened and when the scene moves on.

- `same`: it still fits. `rows` holds fresh before and after values. `changes`
  is empty when the scene already has that value.
- `new`: the same words now give another result, which is in `rows`.
- `lost`: the scene refuses it, and `message` is the scene's own reason.
- `ask-again`: it cannot be judged, and `message` says why.
- Words read by rules are read again. When they now fall on another object, for
  example after a rename, the answer is `ask-again`. The same holds when a picked
  object was removed or renamed and the words now measure from one that was not
  picked.
- A model's reading stands only while no object it changes, no fixture that moves
  along with it, and none picked in the text, was edited since. An object a model
  measured from but nobody picked is not known here.
- `edits.list` holds the edits since `baseRevision`, each with its operations.
  `partial` is true for a restored take or a replaced scene: its title, stage
  size or settings may have changed too, and the operations do not show that.
  The scene keeps at most 100, and fewer when they are large; past that the list
  is empty and `edits.message` is "Many changes since then".

Apply and undo guards (#552):

- Apply sends an operation id and the revision the preview was checked against.
  A retry of the same selection returns the first result; it never edits or
  charges twice. If the scene has moved on, nothing is applied and Retry asks
  for a fresh preview. Requests without a guard (tabs opened before this
  release, and MCP edits) apply against the current scene as before.
- If a paid job could not be confirmed as started, a retry does not start it
  again. Check the render queue first.
- Undo reverts only the fields the command changed. If any of them changed
  since, or an added object was edited or given children, the whole undo is
  refused with the objects named, and the later edit is kept.

The ask bar and one Undo (the simple Studio):

- Guided has the same rail as a bar under the scene. One free change is a single
  line with Reject and Apply. Several changes, or any paid one, keep the list, with
  the cost beside Apply. On a phone the same bar is in a sheet. It is not in Field.
- Without a connection it sends nothing and says so; the text and the proposal stay.
- The typed text and the proposal are in the session, and come back after a reload. The page keeps them, and a request
  or an Apply that is on its way, while the layout changes.
- When the scene moves past the revision a preview was checked against, the bar says
  so, clears the outlines and turns Apply off. It lists the edits saved since, newest
  first, from the scene's own list of edits. Ask again sends the request again;
  nothing asks by itself, because requests are rate limited. In a session
  the proposal is only [checked again](sessions.md#when-the-scene-changed), which asks nothing. Apply
  is also off while a hand edit is not saved yet, and the bar says so.
- If no answer came to an Apply, the bar says that it may already be applied. Apply
  then repeats the same operation id, so it is never applied twice. Until an answer
  comes the checked rows cannot be changed, in either layout: another selection is
  another request, and could not find out.
- The answer to an Apply counts in whatever layout is shown when it comes, while the
  same scene is open.
- Undo and ⌘Z have two sources. Applying a request ends the hand-edit steps, so
  Undo then reverses the request, on the server. Hand edits made after it are undone
  first. The button's tooltip says which is next. After somebody else's edit, Undo no
  longer reaches the request; the Console in Advanced still offers it, and the server
  refuses it if a later edit would be lost. An undone request cannot be redone: ask
  again. Only the last request is undone this way. If the request also started paid
  work, the tooltip and the result say that it goes on and what Undo does not give
  back. The bar says how an Undo ended also beside another open preview.

Deliberate differences from the prototype, kept because of existing bindings:

- Restore take stays palette-only: the prototype's ⇧R is Blockout's ramp tool.
  W (wipe), C (contact sheet), V (viewport), D (compare) and N (rename) are Studio
  or rail keys, so Takes uses B (branch), A (approve), L (copy link), F2 (rename)
  and ↑ ↓, registered only while the panel shows the tree. Save take keeps ⇧T.
- ⌘/Ctrl+Enter to apply is handled inside the rail, because the New scene sheet
  registers it globally; the palette lists "Command rail: apply selected".
- "Undo last command only" is palette-only. ⌘Z reverses a request only while it is
  the last change made here (see above).
- Restore makes the saved snapshot the working scene and marks it Current; only
  Branch saves a new take. The panel says so rather than repeating the
  prototype's "restore creates a new take".
- Compare counts differences between the two snapshots, not operations.
