# VR review of a frozen take (#384)

All XR code shares the scene convention: metres, right-handed, +Y up, plan north −Z (the same as WebXR and three.js).

- **`shared/xr/space.ts`:** a rig (the world pose of the reference-space origin: yaw plus translation), and conversions between world and reference space.
- **`shared/xr/navigation.ts`:**
  - `xrWorldFromSnapshot(takeId, scene, viewpoints)` gives a frozen, read-only view of a take: the desktop review viewpoints, the route stops (at their zone centroids, facing along the route), the walkable floor (experience zones) and teleport blockers (objects standing on the floor). Its `source` is `"double"` until A1 #374 and G2 #379 provide frozen transforms.
  - Reference space preference: standing tries `local-floor`, then `local`; seated tries `local`, then `local-floor`. `local` standing gives an *estimated* floor, so distances are not measurements until calibrated (#385). The seated eye height is 1.2 m.
  - `teleport` goes only to walkable, unblocked floor; a refusal keeps the rig. `snapTurn` pivots about the viewer's world position.
- **`shared/xr/vr-session.ts`:** `VrController` drives a WebXR-shaped system (`navigator.xr` through `client/src/lib/xr-system.ts`, or a mock in tests).
  - **Entry:** explicit only. Without WebXR, or when entry is refused or cancelled, the desktop review stays and focus returns to it.
  - **Tracking:** loss (a null or emulated pose, or a hidden session) suspends teleport and turning until a tracked pose returns.
  - **Exit:** returns the same take ID and origin viewpoint or stop, and removes both session listeners.
  - **T1 binding:** viewer floor position feeds T1 as `presence` inputs, only when the zone set changes.
  - **Frame stats:** median and p95 frame times and a dropped-frame count, from the session's timestamps.
- **`unfilledHeadsetRecord()`:** the record a physical-headset run must fill in. It stays `pending`, with null fields, until observed.

Tests: `worker/test/xr-vr.test.ts`. Fixtures: `tests/fixtures/xr/landmarks.ts`, with landmarks at (0,0,0), (0,0,−2) and (3,0,−2) m, and `tests/fixtures/xr/mock-xr.ts`. These are emulated results only. No headset, camera or location was used.

## VR controls and recovery (#384 continuation)

- **`client/src/components/xr/vr-entry.tsx`:** an isolated *Enter VR* control.
  - Offers a Seated/Standing choice and requests a session only when clicked.
  - Without WebXR the button is `aria-disabled` and its description routes to the desktop review.
  - On exit, or a cancelled or refused request, focus returns to *Enter VR*.
  - A shared review shows it under **Headset review** once the browser reports immersive VR. It walks the take on screen and starts at the chosen stop or viewpoint.
- **`client/src/lib/xr-present.ts`:** draws the review's own three.js scene into the headset, once per eye. It loads only when someone enters VR.
  - A rig group follows `VrController.rig`, and three.js reads the same reference space as the controller, so the picture and the pose agree.
  - The trigger moves to the ringed floor spot, or to a stop within 0.75 m of it. The thumbstick turns one step per push. **Exit VR** hangs low on the left of the first view.
  - The desktop view pauses during VR and catches up with the window size afterwards.
  - If the page loses its graphics context, the session ends by itself, because there is nothing left to draw. Checked with an emulated headset only.
  - If drawing cannot start, the session ends and the desktop review stays.
- **`client/src/lib/xr-take.ts`:** a read-only adapter. With GET requests only, it loads `/api/takes/:id` and that take's viewpoints, and returns the frozen `XrWorld`. A missing take is an error; there is no fallback to the live scene.
- **`VrController`:**
  - `setPosture` changes only height, keeping world scale and landmarks.
  - `resetOrigin` is the explicit *Reset view*; frames never reset on their own.
  - `goToViewpoint` refuses once the session is ending or tracking is lost.
  - `selectStop` picks the nearest named stop within 0.75 m of a controller ray's floor hit.
  - `frameHistogram` counts frames as on time, one interval late, or two or more late.
- **`fixtureCapture()`:** tags emulated evidence with its runtime and its assumed refresh rate. WebXR has no dropped-frame counter, so dropped frames are inferred from `requestAnimationFrame` timestamp gaps. A physical run must state the method it used.
- **`HeadsetRecord`:** now has `operator`, `observedAt` and `captureRef`, for independent operator proof. All remain null until a person runs a named headset.

# Calibrated on-site AR (#385)

- **`shared/xr/ar-session.ts`:**
  - `enterAr(xr)` asks for `immersive-ar` with hit-test. With no WebXR, no AR support, or a refusal, it returns `{mode: "plan"}` with a reason, and the 2D plan opens.
  - `HitReader` returns hit poses only between `begin(frame)` and `end()`. Empty results ask for manual placement.
  - A hit pose is never a surveyed reference.
- **`shared/xr/calibration.ts`:**
  - `solveCalibration` takes exactly two verified, surveyed references, each with units (m, cm, mm, ft or in) and provenance.
    - Up comes from the floor normal. A floor tilted more than 10° is refused.
    - The take and site baselines are projected onto the floor to give yaw and translation, at a fixed 1:1 scale.
    - It refuses, with a retry instruction: baselines under 0.5 m, slopes over 30°, unverified references and hit-test-only anchors.
  - The result is a separate `scenographist.ar-calibration/1` record tied to the take ID. A recalibration is a new record (`supersedes`), and the take is never rewritten.
  - `checkpoint` needs an independent third point.
  - Confidence shows "Accuracy unknown" until a checkpoint is measured.
  - `driftReport` compares initial and post-walk checkpoint errors.
  - Tracking loss or a restart sets `needs-realignment`. Restored tracking alone does not re-validate.
  - Tolerances are per use (visual review 0.10 m, layout check 0.05 m, setting-out 0.01 m) and must be declared before measuring.
  - `unfilledDeviceRecord()` stays `pending` until a named device run is observed.

Tests: `worker/test/xr-ar.test.ts`, using the #385 fixture: A=(0,0,0), B=(1,0,0), C=(0,0,1); yaw 0; translation (2,0,3); C measured at (2.03,0,4.04) gives a 0.05 m residual. These are fixture maths only. No camera, location or AR device was used.

## AR interaction and re-alignment

- **`shared/xr/ar-flow.ts`: `ArCalibrationFlow`**
  - One flow per take, built on the `calibration.ts` result shape.
  - **References:** it offers only the take's own reference points, two at a time.
    - `basisIssues` names whatever is missing for each point: site measurement, unit, provenance, a declared accuracy (± in its unit), or verification.
    - A hit-test pose is never accepted as a survey.
  - **Spacing warning:** before measuring, it warns when the anchors are too close for the declared tolerance. It uses the first-order bound σ(1 + 2d/L) at the farthest point of the take, where:
    - σ is the worse reference accuracy;
    - L is the horizontal baseline;
    - d is the distance from the baseline midpoint.
  - **Floor check:** shows the floor up direction against vertical (limit 10°) and the declared site units. Values are shown in metres.
  - **Checkpoint verdicts:** each one carries an uncertainty, hypot(bound at the checkpoint, checkpoint accuracy). The verdict is:
    - `pass` when error + u ≤ tolerance;
    - `fail` when error − u > tolerance;
    - `inconclusive` otherwise. A near-threshold reading is not rounded into a pass or a fail.
  - **Display precision:** distances are shown to the decimals the accuracy supports: ±2 mm shows three places; ±1 cm shows two.
  - **Residuals:** the initial and post-walk residuals and the drift are recorded. The orientation error from a re-measured baseline is a separate field.
  - **Tracking:** calibrating and using a draft are refused while tracking is lost.
    - A loss after alignment keeps the last calibration as **stale**, for reference only.
    - Restored tracking asks for an explicit **Realign**. The new record supersedes the old one.
  - **Cancel** drops a draft and keeps the committed calibration.
  - **Reset** forgets the device alignment but keeps the chosen references.
  - **Neither** changes the take, which tests check by hashing it before and after.
  - **Switching take** starts clean.
  - **`receipt()`:** the field list S12 attaches to a physical AR receipt. It holds the height error of the marks and of each check, the floor tilt as read, and how far the check moved. The survey is compared with the take when calibrating, and the pointed marks with the survey as typed; both differences are shown and recorded. A check is judged on the worst of its floor error, its height error and its distance from the mark's own surveyed position, and a new intended use drops the checks made before it.
    - It stays `kind: "fixture"` until device, operator and observation time are all filled in by a person.
- **`client/src/components/xr/ar-calibration-panel.tsx`**
  - Opened from **AR on site** in a review of a frozen take (`client/src/components/review/site-review.tsx`), where the person types the survey first. The survey stays on that device.
  - `client/src/lib/ar-present.ts` draws the take over the camera, and `shared/xr/ar-register.ts` ties the session to the survey: the person holds a ring on the same two marks. Pointed positions place the picture and measure checks. They are never stored as references.
  - Marks whose distance differs from the survey by more than the tolerance plus the declared pointing accuracy are refused.
  - A tracking loss removes the take from the picture until the person realigns. A browser that can't keep the controls over the camera (`dom-overlay`) shows the 2D plan instead.
  - It requests AR only from **Open AR**. Absent support, or a denied request, keeps the 2D plan.
  - Floor normal, clock, IDs and tracking come from the host session. In tests they come from mocks.

Tests: `worker/test/xr-ar-flow.test.ts` (15) and `client/src/components/xr/ar-calibration-panel.test.tsx` (5). They use fixture maths and `MockXr` only. No camera, location, AR device or person was involved, so every device field is pending.
