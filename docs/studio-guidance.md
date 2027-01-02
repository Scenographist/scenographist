# The simple Studio and the full workspace

On screen the two layouts are called **Simple** and **Full workspace**. In the code, in
what is stored (`guided`, `advanced`), in `?workspace=` and in most of this page they are
Guided and Advanced. The switch is in the full workspace's header. The simple Studio has
the way there as the last row of Precision, or of a phone's Scene tools; Shift+G and
Commands work in both.

Refs #5, #150. Guidance is optional presentation over the existing Studio:
scene, object, selection, revision, take IDs and editor history stay shared.
Professional retains the existing four modes and controls without adding a
layout row or toolbar width. Commands → Studio: toggle guided help / professional
controls opens the opt-in guidance. Its bounded band contains the workspace
selector and contextual actions; choosing Professional restores mode-button focus. No scene
setting/schema/migration or duplicate selection store was added. Field mode
keeps its existing separate opt-in layout and does not mount this guidance.

Place opens the actual Blockout controls. Walk looks at any
scene from inside at eye height without leaving Guided: walls, stairs and ramps
stop or lift you, doors let you through, and Esc or Stop walking puts the camera
back. While walking, the scene cannot be selected or edited. Windows, native assets
and anything steeper than 45° (a game's own slope limit) stop you; generated models
and stepped platforms are solid boxes. "Stand at" moves you to a room or a saved
view, and Seated lowers the eyes to 1.20 m without changing how you move. It saves
nothing unless you choose "Save this view for reviewers", which adds a review stop
(see `review-links.md`) and leaves the scene as it is. It is not an access or
egress check. Dragging the scene,
or Page Up and Page Down, looks round; F names what is ahead within 2.5 m. P plays the scene's
cues and G is Go when it has any (`docs/playback.md`). *Start walks here* keeps the
place and the way somebody faces with the scene, and *Check what can be reached* names
the rooms and loose objects a visitor cannot get to, or cannot leave again
(`docs/lenses.md`). Walking
off a deck is a fall, and in a game scene J or Space jumps by the game's own
settings. Game's Blockout uses the same controller (`shared/lens/games/play.ts`)
and adds a minimap, a route and markers. Export opens the existing frozen-revision dialog and returns
focus to its opener. No generation or
quote is fabricated. Rehearse opens the existing score dock and focuses its
contents at desktop and phone widths. A score with playable cues remains a
prerequisite for playback; opening the dock saves nothing. Render submission
stays unavailable pending an admitted recipe and approved quote. B4 owns later
score UI/joined acceptance; C1 owns admission/runtime capabilities. Saved scores,
admitted assets and last-valid takes are untouched. No complete joined score
or render acceptance is claimed.

## Who opens what

Everybody opens in the simple Studio, also accounts from before 19 December 2026, which
had only the full workspace. Somebody who chose the full workspace keeps it: Studio never
writes over a stored choice, and `?workspace=` in a link decides for that visit only. The
choice is kept in the browser it was made in, so another browser starts in the simple
Studio. For an older account with no choice Precision is open the first time after the page
is loaded, with a line that says where the full workspace is. A phone keeps the scene
clear: there it is the last row of Scene tools.

## The simple Studio on a computer and a tablet

From 768 px, unless the window is under 500 px high and under 1024 px wide, Guided shows the scene, one header and the ask bar. Nothing else lies on
the scene until it is asked for, except Plan, 3D, Front, From a seat (with seats in the scene), Visitor and Add at the top and the next
action at the bottom left. Visitor is the walk above.

**Front** is the scene from the audience's side, without perspective, so that heights and
widths can be compared; it has a scale bar, and writes the width and the height of the
selection. It is to look and select: it does not turn, has no handles and none of Plan's
lines, and leaves out a World, as Plan does. Wheel or pinch zooms. It never changes the
camera of 3D, which is as it was on the way back. On a phone it is in Scene tools, and in the
header while it is open. Field has no Front and shows 3D meanwhile.

**From a seat** is in the switch only when the scene has seats or a standing area; on a phone
it is called Seat. It shows the scene from a place in that seating and names it, with the height
of the eye above the scene floor, the number the Sightlines panel gives. The buttons, or arrow keys
also from the scene and the switch, go to the next seat or row. It
is a camera only: nothing is edited or saved. Leave seat, Esc or another view ends it, with
the camera and the selection as they were. It also ends, with a message, when the seating
changes. Sightlines opens the whole panel, where the scene has one. It shows the design and
is not a measurement on site.

**The object bar.** One selected object has a bar on the scene: its name and status,
Width, Height, From floor, Place (P), Lock, Duplicate and More, and from 1600 px Show
only this. Under 1200 px all between From floor and More is in Precision only. A phone has
Place in the size sheet, and Duplicate and Show only this at the top of Scene tools. From floor
moves the object; a tilted one has none, because its lowest point is not under its centre. Enter or leaving a field saves, Escape keeps the old
value, and a line says so while a size is typed, or why it cannot be saved. Lock and Place
pressed while a size saves are kept, and follow it. A lock says why the fields are off.
Several objects have "Edit together" instead. A part or a World has no size there: its
fields are in Precision.

**Duplicate** adds one object, saved and undone like any other edit: the same size, turn,
material and notes under the next free name ("Bench 2"), 0.5 m beside the first on the
nearest side that is free and inside the room, and selected. An opening stays in its wall,
whichever way the wall is turned; one in a wall that leans, or with no room left, has no Duplicate.
It is there for basic shapes only, not for a World, a part, a CAD part, an object with a model
or with children, or a locked one. In a full room it is refused with the scene's own reason.

**Show only this** draws only what is selected, on this screen alone. A line on the scene says
so, with Show all. It follows the selection and ends with it, with Show all, or when the simple
Studio is left; a walk is through the whole scene. Hide and show in Groups, hide and lock are
saved edits, and it is neither of them.

**Add** has Wall, Bench, Plinth, Screen, Platform and Person, each at one usual size
(`add-shape.ts`). Bench, Plinth and Screen are plain boxes with that name. It is open by
itself in a scene with nothing in it, and closed to one button in any other; a phone has it in
Scene tools. The shape goes to the free place nearest to the middle of the room, by the same
rule as Duplicate, or else against the room's edges or what stands there, and is selected. One larger than the room is cut to fit, and a line says
to what size. With no free place found, or with the structure locked, the line says so and
nothing is added. It is saved and undone like any other edit, and costs nothing.

**Assumed sizes.** A scene made from a parts list, or blank, can have sizes nobody gave
(`scene-foundation.md`). With nothing selected, no proposal open and no walk, one line under
the scene counts them in parts: "4 parts have assumed sizes", Accept all, Check them and Not
now, which puts the line away until the page is loaded again. Check them shows one part at a time with all its
open sizes. Keep accepts them; a typed size is saved for every unit of the part in one edit,
and what was not typed is accepted with it; Leave it assumed goes on. Enter in a field does
the same as the button, Escape goes back to the Check them that was pressed. A locked part can be kept, not
changed. The room can be accepted; for another size, start a new scene. When only the room is
left, the line gives its assumed size: "Assumed room: 24.00 × 18.00 × 12.00 m, because no
size was given.", or only the height when only that is assumed. Precision has **Parts
and sizes**, with the room and every recorded part, Accept, and Mark as assumed again. A part
there leads to the size fields of its first object. Dashed lines mark what is assumed, only
while the words are on the screen too; an open proposal's outlines take their place. Accept
all is one revision. It keeps the undo steps before it, counts as this page's own change
for Undo of a request, and does not start the guided path again. Undo itself covers objects
only. On a phone all of this is in Scene tools, and nothing is added over the scene. None of
it asks a model or costs anything.

**Precision** is one panel beside the scene, opened from the header, with More, with
Shift+K, with O (at the object list) or with I (at all fields). It has the selection's
sizes, moves with an arrow step of 10 mm, 50 mm or 0.1 m, and its lock; then one row open
at a time: what Field left, the object list with the outliner's groups, hide and lock, the
whole Inspector, Finish, Lights and cues, and what a visitor sees. Below are Takes,
Export, Build sheet, Field mode, New scene and Display units, and links that open the full
workspace (Advanced) already on Dress, Light, Rehearsal, Shoot, Blockout, Console or Scene
JSON. A line in amber names a model that did not load, or rigging outside the playing
area.

**Finish** has the full workspace's Dress controls for the one selected object (its prompt,
provider, price, candidates and Retry), Dress all and the scene's budget. Shift+D opens Dress
all while the row is open. Nothing is priced until it is open, and nothing starts until Draft,
Final or Start is pressed. **Lights and cues** has the light plot, patch and sightlines of a
stage scene, or the daylight of architecture and interior, then what the selected bar or
fixture does, and Rehearsal. A bar that moves takes its fixtures along, and their focus points
stay. Beams, the sun and a seat's view are drawn only while the row is open, and a rehearsal
stops with it. Camera shots stay in the full workspace, because Film uses the visit's [ and ].

- Opening it folds the app's rail, and closing brings the rail back unless the person
  opened it meanwhile. Menu in the header does both.
- Close, or Escape, returns the focus to what opened it. Enter on a row of the list goes
  to Width, and Escape comes back to the row.
- When 3D is lost it opens at the object list by itself and leaves the focus alone.
- A CAD part's draft, a typed prompt, a daylight setting, a cue that is not saved and the place
  in a visit that plays are kept while their row is closed, also in a phone's Scene tools and
  when the device is turned. A prompt (for each object), a daylight setting and a cue also stay
  over Field mode and the full workspace, until the page is left or reloaded. The panel and the
  guided path are not open together.
- The visit's keys, [ and ], and play or pause in Commands open Precision at What a
  visitor sees when the visit is closed, then act.
- A size or a name that is typed and not saved goes on, with the focus, when a tablet is
  turned over 768 px or 3D is lost. Enter still saves it and Escape still drops it.
- What is open is kept while the page is, and not stored.

At 1440 × 900 at least 60% of the window is clear scene, also with the object bar. With
Precision open it is at least 50%: that is a separate number, and the 60% did not change.

**On a tablet** Precision is beside the scene while the Studio is at least 820 px wide.
Under that it goes below the ask bar at full width and the page scrolls, with the scene
at least 280 px high. The state of saving is one word, and touch targets are 44 px. The
Full workspace still changes to its tabbed layout under 1024 px.

## The simple Studio on a phone

The header, the scene, the object list, sheets and a row at the bottom: Adjust, Undo and
Redo, Scene tools, Ask. No sheet is open on entry.

- **Ask** opens the ask bar as a sheet; so does C. It stays as it was while it is closed:
  the text, a running request and a proposal. A proposal, a question or examples that wait
  are counted on the button ("Ask · 1 waiting"), and so is a request or an Apply that failed ("Ask · failed");
  both are announced. An empty scene has Place a platform there instead.
- **Scene tools** has the next action, then Precision's rows (O and I open theirs), Measure
  and Note, which open Field on that tool, Share, and every way into the full workspace. A
  CAD part's draft is kept while the sheet is closed. Part view is drawn here too, with its
  way out.
- **Typing a size** opens the number keys in metres; a comma is read as the decimal mark.
  Feet, and lengths that can be negative, keep the full keyboard. Those keys have no Enter
  or Escape, so while a size is typed the sheet has "Set width 2.22 m" and "Back to 2.00 m".
  Leaving the field still saves, as everywhere.
- **While the keyboard is up** the bottom row is away, and the sheet ends above the keyboard,
  also where the browser does not make the page shorter for it. The field stays above "Set
  width" on low screens too; a phone held sideways gives it the header's height. The row is
  back half a second after the last field is left, also in a window that stays low.
- **A tablet stays a tablet while somebody types**: a keyboard that makes its window lower
  than 500 px does not change it to the phone's layout.
- A typed size, a name, what is in Ask and what is typed in a row of Precision survive the
  keyboard, a turn and a lost connection.
- **Without a connection** Ask and Apply are off and say why. Edits by hand go on: they are
  kept on this page, counted in the status line, and sent on return. They are not kept
  through a reload, and the page says so before one.

## Ask under the scene

A computer and a tablet have the ask bar under the scene; C goes to it. A preview is
drawn as dashed outlines and changes nothing until Apply. Show original, beside
Reject and Apply, hides the outlines and sends nothing; there no panel over the scene
can cover it. Undo reverses the applied
request. A walk hides the bar and keeps what is in it. The pickers and the reason why
commands are unavailable lie over the scene, so that typing does not resize it. At
1440 × 900 the bar at rest is one row, and at least 60% of the window stays clear
scene, also with the object bar; an open preview takes more. At large text the
scene keeps a height that has room for what is on it, and scrolls under the bar. **Voice** puts
what is said into the field and never sends it. Before the first time in a visit a note says
where speech goes. Typing, Stop, Escape, sending, closing Ask, leaving the page and a lost
connection end it, and what was heard stays in the field. A browser without speech, a refused
microphone and a site that turns the microphone off are said in the line above the field. The
app's pages leave the microphone on (`client/public/_headers`). How requests,
stale previews and Undo work is in `takes-and-command-rail.md`.

## The path for a second revision (#543)

A scene with a visitor route, and an earlier take that had one, shows five steps
in Guided: Resume, the change, Compare, Visit and Hand off. On a phone one button
opens the current step in a sheet. A is the take the open scene came from; B is
the scene as it is open. Compare outlines what changed in the scene, A dashed and
B solid, and lists it. The only thing the path saves is a take, when asked to keep
B. Which steps were done is kept in this browser for that exact version; an edit
starts it again. It does not ask for takes when the scene names none, because
asking makes a first one. Sightlines and side by side stay in Takes.

## Names on the canvas (#5, #156, #543)

Guided and Field write object names on the scene, the selected one first. In Plan
they also draw the rooms, the visitor route and its numbered stops, and say how
many there are. A name that would lie over another is left out until the view
moves. The selection's three measurements join its name when they would overlap.
On a phone, Guided writes only the selected name, rooms and stops, so that 55% of
the screen stays clear. The names are hidden from screen readers, because the lists
beside the scene have the objects. Commands has "hide names on the canvas", kept in
this browser. Advanced is as it was, with its planning view. Take thumbnails and
Compare have their own camera and draw none of this.

## The object list by room (#137)

Where a scene has rooms, Guided lists its objects by room, in the order they are
visited, with each room's stops. Rooms that no route visits come after those, then
objects in no room. An object is in the room it stands in; one that stands in none
is in the room it was saved with. Find takes a room's name too. The room is in the
size panel, in what is announced, and in Field's selection line. Names and stop
numbers are the ones on the plan. A scene without rooms keeps its scene order.

## Sheets on a phone (#5, #137, #543)

The size panel, Scene tools and the revision path are sheets over the object list,
under the scene, or beside it on a phone on its side. The scene is drawn whole in
the room that is left, and the actions at the bottom stay. Close, Esc or a swipe
down on a sheet's top closes it, and the list is there again. A size typed and not
left is saved by a swipe, as by Close.

## The selection when a scene opens again (#149, #543)

Guided, Field and Advanced open a scene with what was selected in it last: in this
tab after a reload, and otherwise from this device, for the last 20 scenes of the
account. Only object IDs are stored, in the browser; objects that are gone are left
out. A scene that opens in Guided on a phone has it selected in the list with its
sheet shut, because nobody just chose it; choosing it opens the sheet.

## Large text on a phone (#137)

From 1.5 times the usual text size the words need the screen. The top bar keeps
Back, the workspace and More, which then has Commands. On a phone, Guided keeps the
scene behind "Show plan, 3D", so the object list or an open sheet has the room; a
tablet has room for both. A walk, a placement, or a notice from the 3D view opens it
by itself, and the walk's buttons and what to tap are said beside the scene, not over
it. The scene goes on behind it, so showing it again is immediate and the camera is
where it was. On a low screen Guided scrolls as a page. Find by name is in Options,
and Scene tools has the way to Advanced.

## When it was saved (#5, #156, #543)

Guided and Field say when the scene was last saved, and Guided on a computer and
Advanced also say "from take 3": the take it was last kept as or brought back
from, which is not what it is after an edit. Advanced and Field say it once
the page has read the takes, and do not ask for them. The time is the server's own, from the
scene's edit log, in the reader's clock, with the day when it was not today. A live
edit brings its time; on opening, the last one is read once. A scene that was never
edited says Saved, as before. Phones have the time, and the take in the full wording;
Guided leaves the time out under 380 px and Field under 480 px, where the scene's
name and the selection need the width. With three views in the switch, as with seats in the
scene or in Front, Guided shows no time under 560 px unless the text is large; a screen reader has it. None of it shows while a change is being
saved, waits for a choice or waits for the connection, and a screen reader is told
only that everything is saved, not each new time.

## The first scene's steps (#362)

The first scene an account creates carries its steps on in Guided: one edit, undo,
saved, opened again, Export opened. Each is ticked by what was done, and names the
tool it uses. An edit counts once the server has it, so a refused one does not; a
reload is not an opening. A computer shows the steps in a strip above the scene, a
phone in the object list, so the scene keeps its height. They are kept in this
browser for the account. Hide is remembered, and Commands can show them again.

## Fresh evidence

Base `9da55ea1624662706e2ef9ff31fec7003d32af68`; macOS arm64, Node22.23.4,
local Chromium/software rendering with disposable D1/R2. No hardware result.

- Four TypeScript targets and all946existing client tests passed before the
  final small phone-walk correction; final check is recorded in B1's handoff.
- Existing workspace run:28passed, including all4keyboard brief-to-review
  variants (desktop/reduced-motion/390keyboard/390emulatedtouch), six original
  Studio accessibility/context-loss/selection/focus tests, Tasks loading/error/
  empty/active transitions, Settings account/storage1440/390/320 and Draw/Voice
  accessible controls and typed fallback. Its two new-case failures were fixed:
  phone Walk now mounts its real controller, and asset measurements use the
  source geometry rather than renderer totals including ground/overlays.
- Final `SCENOGRAPHIST_E2E_PORT=4580 npm run test:e2e -- tests/e2e/studio-guide.spec.ts`:
  3passed,40.6s. Guided/Professional preserves the whole stored scene and selection
  at1440/390; keyboard Place/Walk/Export and restored Export focus; axe has zero
  WCAG2A/AA/2.1AA/2.2AA violations in both guided workspaces.
- A GLB built by Scenographist's own handoff writer is measured independently by
  GLTFLoader as2×3×4m, hashed before/after real upload/download, loaded in Studio,
  measured as12source triangles, moved and edited after forced WebGL loss, and
  reopened with identical bytes and placement. The last take ID is retained.
  It remains **visual only** on upload; no imported provenance is upgraded.

The GLB is a synthetic Scenographist-exported fixture, **not evidence of an
admitted native model-worker job or its model provenance**. That acceptance
requires C1's identified admitted output; joined score proof remains B4/A5.
Existing decoder/compression evidence is preserved unchanged. Rendering is local
Chromium evidence; physical phone/VoiceOver/TalkBack acceptance stays #147.
Private #149/#158 artboard approval and designer study stay with B5.

Final exact-source local recheck: all 946 client tests passed (25.53s), four
TypeScript targets passed, and all 3 new Chromium cases passed (33.1s). The real
handoff writer is bundled by esbuild for the Node test fixture, preserving the
existing E2E type boundary rather than adding Worker ambient globals to it.
No original outliner accessible-name assertion, timeout or tolerance changed.

Final Rehearse integration check: four TypeScript targets passed, then all
3 Chromium cases passed (32.9 s), including keyboard focus into the existing
Rehearsal dock, its no-score prerequisite and unchanged stored scene at both
1440 and 390 px. The tests retain the prior selection, Walk, Export, axe and
GLB/context-loss assertions.

CI exposed layout regressions that the earlier local run did not: the added
Professional row could leave the original empty Blockout view hidden, and the
expanded phone guide could affect target-size checks. A compact selector in the tools row still failed the original Linux desktop
keyboard assertion. Guidance now enters through Commands and renders no default
Professional controls or layout space. Its selector sits inside the expanded
guide and returns focus to the current mode when closed. Expanded guidance
is bounded to 25dvh and scrolls internally; entering it or placing/walking
collapses the secondary dock, which Rehearse can explicitly reopen. No scene
setting, take, selection or history identity changes. Native-select typeahead
is exercised by keyboard; no physical OS popup or screen-reader result is claimed.

`SCENOGRAPHIST_E2E_PORT=5580 npm run test:e2e -- tests/e2e/studio-guide.spec.ts tests/e2e/keyboard-brief-to-review.spec.ts`: all 7 cases pass (1.1 min), retaining every original keyboard, reduced-motion, emulated-touch, focus, geometry and axe assertion. Native popup automation was replaced with the installed browser's actual typeahead keys; expected selected values and outcomes were retained. Ordinary final-head CI remains separately recorded in the B1 handoff.

Final follow-up keeps the unmodified Professional layout: four TypeScript
targets pass and all 7 guide/original keyboard Chromium cases pass (1.1 min),
including Commands entry and keyboard return to Professional with restored
focus. CI conclusions on the new exact head are recorded separately in B1.
