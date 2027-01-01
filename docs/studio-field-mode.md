# Viewport-first Studio

Refs #156, #137, #158, #147.

Field mode is an explicit client-only layout of the existing Studio. Open a
scene and choose **Field mode**, or press **Shift+B**. The URL gains `field=1`;
reloading keeps the choice. Nothing is written to the scene to select a layout.
**Back to Studio** (header), **Full Studio** (More) or **Shift+B** removes that
parameter and returns focus to the entry button. Other URL parameters, full Studio and anonymous review remain
available. The development-only field-mode prototype remains a separate demo.

The existing shell, tokens and components are reused. Since the Session 1 design
pass, Field is one full-width canvas with a **Plan / 3D** switch on it (V, or the
palette), a slim header with Back to Studio, the scene name and the saved state
(text plus a mark), the selection strip (name, size, provenance, **Dimensions**)
and the thumb actions **Select, Measure, Note and More**; they sit below the
canvas in portrait and beside it on short landscape screens. Secondary tools are
in one temporary bottom sheet, More. Field draws no Scene dock, JSON, generation
panel or shortcut legend; the dock state is left as it was (including the PR
#540 case of Viewport with the dock open) and comes back on Back to Studio.

The view (shared with Guided's Plan/3D), measurement, draft notes, selection and
3D camera live on the Studio page, so closing a sheet, rotating or going Back
keeps them. Back shows a dismissible "Back from Field" notice naming what was
kept, and focus returns to the control that opened Field.

Plan has a zoom readout with minus, plus and Fit in its lower right corner, in
Field and in Guided. 100% is the size a scene's Plan first opens at; Fit shows
the whole scene. The zoom and centre are kept per scene until the page is
reloaded, through 3D, Field, Back and Guided / Advanced. Advanced's Blockout Plan
opens there too: it has the keys and shows the percentage in its caption, but no
buttons, because that pane can be too small for them. Field draws no frame rate,
grid note or selection size on the canvas; the scale bar stays.

The last measurement and the draft notes can be read outside Field: in Guided on
a computer in Precision, From the site, and on a phone in the object's size sheet and
in Scene tools, From the site (the object list marks their rows "note"), in Advanced above the inspector. **Open in Field** goes to
the note or the measurement. They are still only in this browser.

A sheet takes its own place between the scene and the thumb actions, and beside
the scene on a phone on its side. Nothing is darkened: the scene is drawn whole in
the room that is left, and picking, Plan / 3D and the thumb actions work while a
sheet is open. Close, Escape, Back, the action that opened it, or a swipe down on
its top closes it. A size that was typed and not left is saved for the object it
was typed for when another one is tapped. Only with a phone's keyboard up, on a
narrow screen, does a sheet lie over the thumb actions.

On a phone on its side Field closes the app's rail and brings it back on
rotation or on leaving. Above a phone's keyboard the Note sheet keeps its title,
Save draft and the field in view, and the rest scrolls.

| Action | Keyboard alternative | Closing / focus |
| --- | --- | --- |
| Select in the canvas | Q or O opens the real outliner; Tab and Enter select a row | Escape or selecting a row returns to Select |
| Measure two picked places | M opens the sheet: the clear gap from the selected object to another by name, or two points by coordinates | Keep measurement, Measure coordinates or Escape returns to Measure |
| Note on the selected object | N opens the Note sheet; the draft is kept on this device as you type; Attach adds the last measurement | Escape, Save draft or swipe down returns to Note; the draft stays |
| Post a note for yourself | Post for me only in Note, on the latest saved take. No link is made and no reviewer sees it | Stays on Note |
| Post a note / comment on a saved take | Shift+J, or Post to review in Note, opens the saved-take handoff | Escape returns to Note |
| Plan or 3D | V, the switch on the canvas, or the palette | Focus stays on the switch |
| Dimensions of the selection (width, depth, height) | Dimensions in the selection strip, or Shift+I; All properties goes on to the inspector | Escape returns to Dimensions; the browser's Back closes the sheet and saves the size being typed |
| Zoom the Plan | + and _ step, 0 fits; or the buttons on the canvas | Focus stays on the button |
| More tools (Undo/Redo, Find object, saved-take comment, Takes, Share, Export, Full Studio, inspector) | Shift+M; Tab through the tools | Escape returns to More |
| Inspect selection | I opens More with the first inspector input focused | Escape returns to More; an in-flight edit keeps a focus target in the sheet |
| Takes, sharing and export | Tab/Enter in More; existing Studio shortcuts remain available | Closing returns to the captured opener; More handoffs return to More |
| Full Studio | Shift+B; W/E/R or 1–4 also return to their full Studio tool/mode | Focus returns to Field mode |

Inputs retain their ordinary text editing shortcuts. Radix sheets retain their
focus trap, Escape dismissal and reduced-motion styles from the shared system.
The selection/outliner and WebGL-loss recovery behavior is inherited from #137.
Losing WebGL does not prevent choosing an object or editing it in More.

## Measurement and comments

A pick goes to the edge or corner it is near, 12 px for a mouse and 24 px for a
finger; a corner only near the end of
a side, and an opening's edge before its wall's when both are about as near. Split
parts do not snap, and an object with a model snaps to its box. The result names the objects
it is between and is written to two decimals. In Plan it is the distance seen
from above, without heights; in 3D it is along the line. The sheet also gives the
selected object's width, depth and height, and the clear gap in plan to an object
chosen by name, as both are turned. The line and its length stay drawn in Field
and Guided until the geometry changes or Measure again. A save between the two
picks keeps the first, unless it changed the geometry. Advanced's own Measure tool is as it was.

Measurements are scene-space distances in canonical metres. The shared formatter
and `LengthInput` accept the same explicit/mixed units as full Studio, following
the scene's display preference. Measuring, switching layouts or changing display
preferences does not write object geometry. A geometry change, in Field or in
Studio, clears the local measurement. These distances are not certified site measurements.

A Field **draft note** is text in this browser only (`localStorage`, per scene
and object), marked "Draft · not posted · kept on this device". It is not a
review comment and is not stored with the take: the API has no draft store.
Posting is an explicit handoff to **existing saved-take review**, not a second
local comment store. It checks the selected immutable take for the visible
object, displays its saved name/revision/provenance, and requires an explicit
Create link action. A missing/hidden object, failed lookup or absent take blocks
link creation until the owner chooses/verifies a suitable saved take. Retry does
not claim that an unverified target exists. Selecting another object or take
clears the previous link, including late responses from its old scope.

Open saved-take review carries only the encoded object ID as a selection hint.
The review's existing permission checks and stored snapshot remain authoritative.
An unknown ID leaves its keyboard pin chooser empty and disabled until the
reviewer chooses a real visible object. When this browser has a draft note for the
object, the review fills it in as a new pin, ready to post once there is a name.
The text is read from this browser and is never in the link, so nobody else who
opens it gets it. Posting it removes the draft, unless the draft was changed
meanwhile. Picking another object in the review leaves the note with its own, and
Cancel keeps it as a draft. A note over 4,000 characters says it is too long to
post. Comments still use the existing pinned
thread, take, anchor and revision contracts.

## Reproduction and acceptance limits

`tests/e2e/field-studio.spec.ts` creates a synthetic scene through the real local
Worker/D1/R2 API. It checks actual canvas rectangles at 390×844, 844×390, 320×568
and 1440×900, 44 px primary hit areas, resize/reload, geometry preservation,
keyboard-only selection → measurement → editing → saved-take comment, take
changes/invalid hints, touch Plan picks, imperial display, WebGL loss/restart,
and axe at 390 px. It measures canvas height against the entire emulated screen
height, including the shell. Open sheets intentionally overlay the viewport.
`share-sheet.test.tsx` separately checks immutable target validation, failed
lookup retry and late-response isolation.

Run with Node 22:

```sh
npm run check
npm run test:client -- --maxWorkers=2
npm run test:worker -- --maxWorkers=2
SCENOGRAPHIST_E2E_PORT=50500 npm run test:e2e -- tests/e2e/field-studio.spec.ts tests/e2e/studio-a11y.spec.ts tests/e2e/keyboard-brief-to-review.spec.ts tests/e2e/field-mode-prototype.spec.ts
```

The local production-build run on 9 December 2026 used Chromium159.0.8154.6,
WebGL2 / ANGLE SwiftShader. All18 focused cases passed in2.3minutes. The settled
canvas rectangles (fully on screen, sheets closed) were:

| Emulated screen | Actual canvas | Height / screen height |
| --- | --- | --- |
| 390×844 | 390×626 | 74.2% |
| 844×390, existing sidebar open | 380×265 | 67.9% |
| 320×568 | 320×350 | 61.6% |
| 1440×900, existing sidebar open | 1184×682 | 75.8% |

All four primary actions were at least44px in both dimensions, fully on screen,
with their enabled centres hit-tested. Six field-mode axe scans reported zero
violations: empty selection, chooser, coordinate measurement, More, saved-take
handoff and forced context loss. These are measured software results, not a
claim about native browser chrome or device safe areas.

Chromium touch emulation, DOM accessible names and axe are software evidence.
VoiceOver, TalkBack, physical touch/reach, native keyboard occlusion and browser
safe areas require actual device testing under #147. No spoken object-name
result is inferred here. The generating/failed/ready name test uses explicitly
mocked job-list states and initiates no provider job. Private design references,
screenshots and raw traces remain outside public evidence. Owner review of the
private #158 references remains separate from software verification.

Rollback is to hide the entry button/shortcut and stop distributing `field=1`
URLs. No schema, migration, stored-scene rewrite, infrastructure or provider
configuration is introduced by this layout.
