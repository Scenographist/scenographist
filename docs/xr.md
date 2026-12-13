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
  - It is not mounted in Studio or Review yet; that is the shell owners' decision.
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
