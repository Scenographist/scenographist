# Draw pointer and resize contract (#151)

Draw accepts one primary mouse, pen or touch contact at a time. It captures that
pointer until completion. Pointer IDs isolate additional contacts, and tool,
colour and stroke width are captured when a stroke begins. A pointer leaving the
board continues the same stroke; coordinates clamp to the document edges.
`pointercancel`, unexpected lost capture, window blur, tool changes and display
resizing discard the draft without adding an undo action or clearing redo.
Committed strokes remain intact.

The document and PNG buffer are 800 × 600 pixels. A ResizeObserver fits its 4:3
CSS display to the available content box, including narrow portrait and short
landscape layouts. Pointer positions map from the canvas's actual bounding box
into this buffer; CSS pixels and device pixels are not assumed equal. Resizing
never resizes the buffer or rescales stored actions. The existing stroke-width
value is in document pixels. `touch-action: none` applies to the canvas only;
controls and the rest of the page keep their normal gesture handling. Header
wrapping and a scrollable tool rail keep the board within its available space.
Button dimensions and hit-area work remain in #155.

## Acceptance evidence

`tests/e2e/draw-pointers.spec.ts` runs against the production client through the
existing local Worker test server. Read-only authored user/project responses
supply the shell; any API write fails the fixture. The tests enable Generate
Vector using the completed stroke but never submit generation or a payment.
Screenshots and traces are disabled for this suite.

Fifteen Chromium cases use trusted CDP touch, pen and mouse events, a 2× device
scale factor, 320/390 px portrait layouts and 844×320/390 landscape layouts:

| Criterion | Independent browser checks |
| --- | --- |
| Same stroke enables Generate Vector | Identical nine-point route with all three input types at both widths; enabled state, visible ink at a known buffer coordinate, trusted captured movement |
| Board fits at 320 and 390 px | Positive canvas bounds wholly inside the viewport; document has no horizontal overflow; repeat after rotation and return |
| Touch edges and undo/redo | Captured strokes extend beyond each of the four edges; actual edge pixels contain ink; touch undo/redo remains functional in landscape |
| Retention through resize/rotation | Buffer dimensions and native drawing commands stay identical; pixel presence/bounds remain correct; line, rectangle, circle and eraser histories replay |
| Cancellation has no partial stroke | Native touch cancellation and unexpected capture loss remove draft ink; no new history; redo survives; resizing a live stroke preserves the previously committed drawing |
| Additional contacts | A second touch and its release cannot draw a palm path, finish the primary stroke or add a second undo action |

The two original baseline checks failed before implementation: the canvas did
not fit at 320 px, and touch left Generate Vector disabled at 390 px. Initial local
verification at `c4fcce0`: **15 browser cases passed (30.0 s)**, **434 client tests passed**, all
four TypeScript configurations, production build, four diagnostic-privacy tests
and three security smoke tests passed. Node 22.23.4 matches CI's Node 22 major.
The first exact-head CI run used Chrome 159.0.8154.6: 57 browser cases passed,
five new Draw cases failed after touch Undo taps, and three existing cases were
skipped. All existing browser cases and eight other CI checks passed, including
825 Worker / 434 client tests. That run is not green. The same three affected
flows passed locally in bundled Chrome 159 (29.8 s); no Linux-only cause is
inferred from that result. The follow-up removes redundant pointer-down default
cancellation, since canvas-local touch-action already controls direct gestures,
and retains every touch/history assertion. Authored scalar native-control
failure diagnostics distinguish pointer delivery from activation. Final
exact-head CI results are recorded in the PR and issue.

The second Linux run also had 57 passes / five new touch-control failures /
three skips (8.9 min), so removing default cancellation did not establish a fix
for that test-input issue. Native diagnostics show trusted touch down/up on the
correct Undo target with no click emitted, not a lost undo-state update. The
fixture now delivers stroke samples on rendered frames and uses CDP's native
50 ms touch-tap gesture for controls. It requires trusted touch down/up, a
trusted click and the original history/pixel assertions. No DOM click, mouse
fallback, retry or target-area change is used. This is explicit emulation
fidelity work, not proof of a particular physical-device cause. The current native-touch
fixture passes all 15 local cases (28.9 s) under bundled Chrome 159.0.8154.6; all
four TypeScript configurations pass. The full client suite remains 434 passing
cases on the unchanged application code.

Rotation compares native command/coordinate/style equality and independently
checks rendered ink bounds within two buffer pixels. Whole-bitmap byte hashes
changed during resize/readback in Chromium and are not treated as geometry
loss or as evidence of a particular rendering backend. Earlier over-strict hash
checks failed; all command-based checks pass. A first multi-contact fixture
incorrectly used CDP touchEnd with a retained primary contact; supplying the
remaining contacts with touchMove corrects that fixture without changing app
code. The initial Node 26 client run exposed nine existing plan-checkout storage
setup failures; the unchanged full client suite passes under supported CI Node
22. No unrelated storage test or production code was changed.

Reproduce with the locked dependencies and Node 22:

```sh
npm ci
npm run check
npm run test:client
npm run test:e2e -- tests/e2e/draw-pointers.spec.ts
node --test scripts/e2e-diagnostics.test.mjs
node --import tsx --test scripts/security-smoke.test.mjs
```

The browser test runner builds the production client and initializes disposable
local state. It does not access production or invoke a provider. These are
emulated Chromium input/viewport checks, not physical-device, Safari, palm
classification, or field-performance acceptance; #147/#157 retain that scope.
No schema, migration, dependency or provider behavior changes are required.

The event/capture/cancellation model follows the
[W3C Pointer Events specification](https://www.w3.org/TR/pointerevents3/), with
[CDP Input](https://chromedevtools.github.io/devtools-protocol/tot/Input/) used for
trusted browser input in the fixture.
