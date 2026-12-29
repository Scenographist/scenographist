# Draw pointer and resize contract (#151)

The board is no longer a destination. A blank board opens inside New scene from
**Draw** and returns one reference image to the brief with **Add to brief**;
`/draw` without a photo opens New scene with the board ready. Marking up a
project photo still opens the board on its own page from that photo.
In New scene, Cancel and Escape ask before they discard a drawing, and asking for
New scene again keeps it. While a sketch is being added the board takes no
changes, and one discarded meanwhile stays out of the brief.

Under the board, **What it shows, in words** becomes the picture's name and alt
text on this device; it is not sent. With nothing drawn, **Add these words to the
brief** puts them in the brief. A sketch has **Edit** while the form is open: the
board gets its strokes back, and the new picture takes the old one's place only
once it is stored, also with six pictures. The strokes are held in memory, so
after a reload or in another form only **Remove** is offered. The old upload
stays in storage; nothing in the app removes it yet.

**Voice**, beside Draw, writes what is heard in a box of its own, *What was
heard*, where it can be changed. **Add to the brief** puts it after the sentence
the cursor was in; **Discard** drops it. Typing in the brief or in the box, or
Escape, stops the recording. The words wait while the person draws or reviews, and the review
lists them as not in the brief yet.

Closing the sheet, Start blank, the free sample, Open the scene and opening New
scene again ask first when something in the form is held nowhere else: heard
words, a typed brief, a picture, or an upload on its way. A typed brief is kept
as this device's draft when there is room for it, so closing asks about it only
when another draft is there or the browser keeps none. The kind of
scene and the project are kept with it. A reload gets the browser's own question.

While a request is on its way, such as Start blank or the free sample, a
recording ends and the form cannot be changed: the reply closes the form, and
what was added meanwhile would go with it. After a refusal it can be used again.

The first press of Voice in a visit says that the browser turns speech into text
and may send it to the company that makes the browser. Nothing listens until **Start listening**. **Cancel** and
Escape go back, and the next press asks again. A visit lasts until the page is
loaded again; another account signed in on the same page is asked too. Dictation
in the project chat shows the same note, once for both. A browser without speech
input shows no note: Voice says at once that it is not available.

Draw accepts one primary mouse, pen or touch contact at a time and captures its
pointer until completion. Pointer IDs isolate additional contacts. Tool, colour
and width are captured at stroke start. A pointer leaving the board continues
the same stroke, with coordinates clamped to the document edges. Pointer
cancellation, unexpected lost capture, blur, tool changes and display resizing
discard the draft without adding an undo action or clearing redo. Committed
strokes remain intact.

The document/PNG buffer is 800 × 600 pixels. ResizeObserver fits its 4:3 CSS
display to the available content box. Pointer positions map from the actual
canvas bounds into this buffer; CSS and device pixels are not assumed equal.
Resizing never changes the buffer or rescales stored actions. Stroke width is
in document pixels. `touch-action: none` and native non-passive touch-start/move default guards
apply only to the canvas. Drawing still uses pointer events. Toolbar taps keep
their normal native defaults. Header
wrapping and a scrollable rail fit narrow/short layouts; button dimensions and
hit-area work remain in #155. No schema, migration or dependency changes.

## Markup over a site photo (#158, owner decision D9)

Files offers **Mark up** on an image; it opens `/draw?project=<id>&file=<id>`.
Draw reads that file with the owner's session and letterboxes it, whole and
uncropped, into the 800 × 600 document. Markup is painted on its own layer, so
the eraser removes markup and never the photo. **Save to project** uploads one
flattened PNG (`<photo name>-markup.png`) to the same project through
`uploadProjectFile`; identical bytes are not stored twice and the photo itself
is never changed. The label reads *Not saved* until a validated receipt, then
*Saved to <project>*; a failure keeps the strokes and offers **Retry save**.
Leaving with unsaved markup asks first.

An unknown file, another account's file or a missing project shows *Photo
unavailable*: nothing is saved and Generate stays disabled. From a photo,
Generate saves the markup first and opens the photo's own project with that
markup attached; it never creates a project. While a save is running, Save and
Generate cannot start a second upload. Opening a photo makes its project the
remembered one, so New Task defaults to it. At 320 px the two Generate buttons
wrap instead of running off the screen. Without `?project=&file=`, Draw
behaves as before. Evidence: `tests/e2e/site-visit-handoff.spec.ts`.

## Strokes inside the PNG (#1231)

A PNG saved by Draw also holds its strokes, in one `iTXt` chunk named
`scenographist-drawing` (`shared/drawing/document.ts`). Any viewer shows the picture.
*Mark up* on such a file opens the strokes over the original photo, so they can be
undone and added to; saving makes a new file with the same name. The sketch that New
scene adds to a brief holds its strokes too.

- When the photo has been deleted, or the strokes cannot be read, the picture is
  marked up as before and the page says why.
- More than 5,000 strokes, or 4 MB of them, are saved as a picture only.
- **What was erased is not in the file** (`shared/drawing/erased.ts`). A stroke is
  cut where all of its width was erased, and so is an eraser stroke that touches no
  ink that is left. The picture stays the same. While the page stays open, undo
  still brings erased strokes back; after the file is opened again it does not. A
  strip of a stroke that is still partly visible keeps its full width in the file.
- **A stroke that another stroke covers stays in the file.** Somebody who is given
  the file from Files could read it. *Download* in Draw saves the picture without
  any strokes.
  A picture sent to a model goes without them (`withoutDrawing`): scene briefs,
  worlds, objects and layout from an image. If a damaged file still holds strokes
  that cannot be taken out, nothing is sent.
- Not built yet: labels.

### Rooms from a plan

`shared/drawing/rooms.ts` reads rooms from the strokes by fixed rules, without a model. In New scene they are offered on *Parts and sizes*, under the
parts list (`client/src/components/drawn-rooms/`), for sketches made in that form.
After a reload the strokes are gone from the form, but rooms added before can still
get a height or be taken back.

| | |
|---|---|
| Read as a room | A rectangle, or four *Line* strokes that close at right angles (within 12 px and 5 degrees), also turned on the page |
| Left alone, and counted | Circles, pen strokes, open or slanted shapes, sides under 12 px, a rectangle that lost a wall to the eraser |
| Not read | A wall drawn once for two rooms counts for one of them. Doors, windows and L-shapes are not recognised. |
| More than 500 lines | Only rectangles are read |
| Over a photo | Nothing is read: a photo has perspective |

- **Size** comes only from a length the designer gives for one side of one room. That
  side is `confirmed`. The others follow from the drawing and are `suggested`. Without
  a length every size is `unresolved`.
- **Height** is always `unresolved` until the designer sets it. A room becomes a row
  only when all three sizes are there, and the row marks a suggested size as assumed.
- **Taking back** (`withoutRooms`) removes the added rooms and keeps every other edit.
- Where a room sits on the page is not kept: a breakdown has no place for it.

- **Deleting a part** moves the numbers by which the proposal points at parts, so every
  room keeps its own.

Tests: `worker/test/drawing-rooms.test.ts`, `drawn-rooms.test.tsx`,
`parts-step.test.tsx` and `tests/e2e/drawn-rooms.spec.ts`.

## Acceptance evidence

`tests/e2e/draw-pointers.spec.ts` uses the production client/local Worker server.
Read-only authored user/project responses supply the shell; any API write fails
the fixture. Add to brief is enabled using the completed stroke but never
pressed. Automatic failure captures and Playwright trace artifacts are off.
In-memory compositor frame fences are discarded; they are never saved, attached
or uploaded. The independent probe emits only aggregate native input-event
name counts, not raw trace data or arguments.

The final fixture uses the supported full Chromium new-headless channel and
explicitly emulates a phone with touch and 2× device scale.
It verifies actual CSS viewport widths, excluding a scaled desktop false pass.
Raw gestures activate the page and wait for locator visibility/stability before
touch-down, when
touch-action is latched. A discarded in-memory raster fence requests surface
presentation before raw gestures and control taps. Stroke samples arrive on rendered frames; controls use the same raw CDP touch-input session as the stroke. The default
primary contact remains consistent, with a separate secondary contact for the
multi-touch case. Control assertions require trusted touch down/up, a trusted
click and the original history/pixel result. No DOM click, mouse fallback,
retry, target-area change or timeout increase is used.

Sixteen cases comprise an independent input-driver control plus fifteen Draw
cases at 320/390 portrait and 844×320/390 landscape:

| Criterion | Browser evidence |
| --- | --- |
| Same stroke enables Add to brief | Identical nine-point/eight-move route via trusted touch/pen/mouse at both widths; visible ink at a known buffer coordinate, captured movement and rotation to landscape and back |
| Board fits | Positive canvas bounds inside the viewport, actual CSS width equals the configured viewport and no horizontal document overflow; repeat after rotation and return |
| Touch edges and undo/redo | Captured strokes extend beyond all four edges; edge pixels contain ink; touch undo/redo works after rotation |
| Resize/rotation retention | Buffer dimensions and native drawing commands/coordinates/styles stay identical; rendered ink remains; line/rectangle/circle/eraser history replays |
| Cancellation | Native touchCancel and unexpected lost capture remove draft ink without adding history; redo survives; live resize preserves the committed drawing |
| Additional contacts | A second touch and release cannot draw a palm path, finish the primary stroke or add another undo action |
| Independent driver | The same canvas-local gesture policy on a plain captured canvas followed by a plain-button touch tap emits trusted down/up/click without Draw, React or shared controls |

The current mobile fixture passes **16 local cases (36.2 s)** in bundled Chrome
159.0.8154.6 under Node 22.23.4. The unchanged application code passes all
**434 client tests**. Four TypeScript targets, production build, four privacy
checks and three security smoke tests passed during implementation; exact final
head/full-suite CI evidence is recorded in the PR and issue.

## Verification history and limits

Two baseline checks failed before implementation: overflow at 320 px and touch
leaving Generate Vector (Add to brief today) disabled at 390 px. Earlier Linux runs failed native
touch Undo activation, including an independent plain canvas/button. Full
Chromium, one CDP session, foreground/stability and compositor readiness alone
did not resolve this. Those runs are not acceptance passes. At `e07ff9e`, the
isolated job passed ten cases and failed six: native input tracing showed a
fling after the CSS-only canvas stroke and no delivered button click.

A canvas-only native, non-passive touch-start/move listener now prevents the
browser's default gesture while pointer events retain drawing/capture. The
independent control uses this same explicit gesture policy; it contains no Draw,
React or shared controls. The regression asserts trusted touch-start default
prevention on the real canvas and its absence on toolbar controls, then requires
trusted touch down/up/click and the actual undo/redo pixel/history result. No
button workaround, DOM click, mouse fallback, retry or timeout increase is used.
The Linux focused job at `33e875a` passes all sixteen cases with this guard.
Local Chromium also no longer shows the observed native fling sequence. Exact-head
and full-suite evidence is recorded in the PR/issue after each exact-head run;
no physical-device cause is inferred from these emulation results.

The path-scoped `Draw input` workflow runs the same sixteen cases in isolation
and uses the GitHub reporter for bounded failure annotations. The original
full Studio workflow retains every case for integration coverage. Both publish
only the existing scalar diagnostic summary as a failed-run artifact; no raw
reports, screenshots or traces are uploaded.

Rotation compares native geometry/style equality and independent ink bounds
within two buffer pixels. Whole-bitmap hashes changed during resize/readback
and are not treated as geometry loss or proof of a rendering backend. Earlier
strict hash checks failed. A first multi-contact fixture also incorrectly ended
the primary contact; the corrected active-contact sequence passes. The initial
Node 26 client run had nine existing plan-checkout storage setup failures; the
unchanged full suite passes on CI's Node 22 major. No unrelated storage setup or
production checkout code was changed.

Reproduce with locked dependencies and Node 22:

```sh
npm ci
npx playwright install chromium
npm run check
npm run test:client
npm run test:e2e -- tests/e2e/draw-pointers.spec.ts
node --test scripts/e2e-diagnostics.test.mjs
node --import tsx --test scripts/security-smoke.test.mjs
```

`scripts/ci/draw-specs.sh` selects the specs this workflow runs. CI's
`workflow-lint` job runs it on every pull request, so a new spec that opens
`/draw` without being selected fails there even when this workflow's paths do
not trigger. The selection is the `selected=(...)` line of that script; a new
Draw spec is added there and in both `paths` lists of the workflow. The
diagnostics step fails on a missing, empty or all-skipped report, a duplicate
test id, an unapproved skip or more skips than approved (see [ci.md](ci.md)).

The runner builds the client and initializes disposable local state. No
production access, provider calls or private design assets are involved. These
are emulated Chromium checks, not physical-device, Safari, palm classification
or field-performance acceptance; #147/#157 retain that scope.

Primary contracts: [W3C Pointer Events](https://www.w3.org/TR/pointerevents3/)
[W3C Touch Events](https://www.w3.org/TR/touch-events/#the-touchstart-event),
[CDP Input](https://chromedevtools.github.io/devtools-protocol/tot/Input/) and
[Playwright browser/runtime distinctions](https://playwright.dev/docs/browsers#chromium-new-headless-mode).
