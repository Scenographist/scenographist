# Draw pointer and resize contract (#151)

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
in document pixels. `touch-action: none` applies only to the canvas. Header
wrapping and a scrollable rail fit narrow/short layouts; button dimensions and
hit-area work remain in #155. No schema, migration or dependency changes.

## Acceptance evidence

`tests/e2e/draw-pointers.spec.ts` uses the production client/local Worker server.
Read-only authored user/project responses supply the shell; any API write fails
the fixture. Generate Vector is enabled using the completed stroke but never
submitted. Automatic failure captures and Playwright trace artifacts are off.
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
| Same stroke enables Generate Vector | Identical nine-point/eight-move route via trusted touch/pen/mouse at both widths; visible ink at a known buffer coordinate and captured movement |
| Board fits | Positive canvas bounds inside the viewport, actual CSS width equals the configured viewport and no horizontal document overflow; repeat after rotation and return |
| Touch edges and undo/redo | Captured strokes extend beyond all four edges; edge pixels contain ink; touch undo/redo works after rotation |
| Resize/rotation retention | Buffer dimensions and native drawing commands/coordinates/styles stay identical; rendered ink remains; line/rectangle/circle/eraser history replays |
| Cancellation | Native touchCancel and unexpected lost capture remove draft ink without adding history; redo survives; live resize preserves the committed drawing |
| Additional contacts | A second touch and release cannot draw a palm path, finish the primary stroke or add another undo action |
| Independent driver | A captured stroke on a plain canvas followed by a plain-button touch tap emits trusted down/up/click without Draw, React or shared controls |

The current mobile fixture passes **16 local cases (33.6 s)** in bundled Chrome
159.0.8154.6 under Node 22.23.4. The unchanged application code passes all
**434 client tests**. Four TypeScript targets, production build, four privacy
checks and three security smoke tests passed during implementation; exact final
head/full-suite CI evidence is recorded in the PR and issue.

## Verification history and limits

Two baseline checks failed before implementation: overflow at 320 px and touch
leaving Generate Vector disabled at 390 px. Local Chrome 158/159 runs passed,
but desktop-touch emulation exposed different Linux activation behavior:

| CI head | Actual Linux browser result | Finding |
| --- | --- | --- |
| `c4fcce0` | 57 passed / five new failures / three skips, 9.2 min | Touch Undo did not activate in some flows |
| `26af0fa` | 57 passed / five new failures / three skips, 8.9 min | Trusted down/up reached Undo; no click emitted. Removing redundant pointer-down default cancellation did not establish a fix for this fixture issue |
| `9ebacdc` | 49 passed / thirteen new failures / three skips, 13.5 min | The experimental CDP tap gesture did not reliably emit clicks and was removed |
| `f8111a6` | 57 passed / six new failures / three skips, 11.7 min | A plain captured canvas and plain button reproduced missing click delivery without Draw or React |
| `9e8f6c5` | 57 passed / six new failures / three skips, 11.6 min | Full Chromium also reproduced the independent failure; runtime selection alone did not resolve it |
| `a4ca833` isolated | 10 passed / six failures, 2.1 min | One raw input session still reproduced missing clicks on the independent control; session consistency alone did not resolve it |
| `7d77264` isolated | 10 passed / six failures, 2.2 min | Visibility/stability and foreground checks did not resolve it; native event times show ordinary short contacts, visible/focused page, no click |

None of those runs is green. All 47 existing executed browser cases and eight
other checks passed in each run, including 825 Worker / 434 client tests. The
final driver uses full Chromium (`channel: "chromium"`), explicit mobile
emulation, one raw CDP touch-input session for strokes and taps, and an
independent activation control, retaining
all original touch/history checks. Neither runtime failure is reported as an application-history defect or a
successful acceptance check. One raw CDP session now delivers both strokes and
control taps; all trusted-event/history assertions remain. This is a driver
consistency change, not an application undo-handler workaround.
No particular physical-device cause is inferred from these emulation results.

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

The runner builds the client and initializes disposable local state. No
production access, provider calls or private design assets are involved. These
are emulated Chromium checks, not physical-device, Safari, palm classification
or field-performance acceptance; #147/#157 retain that scope.

Primary contracts: [W3C Pointer Events](https://www.w3.org/TR/pointerevents3/)
[CDP Input](https://chromedevtools.github.io/devtools-protocol/tot/Input/) and
[Playwright browser/runtime distinctions](https://playwright.dev/docs/browsers#chromium-new-headless-mode).
