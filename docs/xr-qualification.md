# Frozen VR and calibrated AR lifecycle checks

## Software qualification

- **#384** Request isolation covers rejected and delayed sessions, cancellation, runtime session end and hidden or blurred views. Poses from an inactive session cannot restore locomotion. A frozen snapshot and its origin remain the inputs during review. Exit and runtime end restore focus.
- **#385** Calibration passes survey anchors, the baseline and an independent checkpoint through the same leveled floor frame. The synthetic survey applies an eight-degree floor tilt and then checks zero heading and checkpoint error in the leveled frame. Non-finite measurements and degenerate floor normals are rejected. Cancelling a recalibration keeps the prior committed calibration. Hiding the page, replacing the take or ending the session removes live alignment confidence. Plan fallback remains usable.
- The automated XR cases use deterministic session doubles. Browser lifecycle behavior follows the WebXR session end event. [MDN XRSession end event](https://developer.mozilla.org/en-US/docs/Web/API/XRSession/end_event)

## Headset check on a frozen review link

Select a journey stop, then open **Headset review** with Enter, Space or a tap. The command palette also lists **Check headset support**. The disclosure shows the displayed take, selected visit and browser capability result. Tab moves from the disclosure to **Continue on screen**. Activate it to close the check and focus the selected stop or viewpoint. When no position is selected, focus returns to the scene viewport. The review link stays open at the same take and camera position.

The check asks the browser about support for `immersive-vr`. The browser fixture simulates an unavailable headset, a failed capability check and support for an immersive session. These cases exercise the flat-screen fallback.

- The unavailable status keeps the frozen Room B selection in the readiness panel, with keyboard focus on **Continue on screen**. [Desktop, 1440 × 900](evidence/frozen-review-headset/desktop.png)
- The failed capability check keeps the same take and visit visible and offers the same recovery by touch. [Phone, 390 × 844](evidence/frozen-review-headset/phone.png)

## VR in a shared review (emulated)

`tests/e2e/review-vr.spec.ts` opens a real frozen review link in Chromium with an emulated headset (`tests/fixtures/xr/browser-headset.ts`). It gives three.js a real framebuffer and reads back what each eye was shown. The test covers a refused request, entry at the chosen stop, a different picture per eye, one turn per stick push, a refused and an accepted floor move, the in-world and on-page exits, focus and stop on return, and a second visit. It also checks that the review sends no writes.

- At stop B, facing Room C, left eye and right eye. [Entry](evidence/vr-review/emulated-start.png)
- After a move across open floor. [Moved](evidence/vr-review/emulated-moved.png)

This is software evidence only. Comfort, scale, text legibility, controller mapping and frame rate on a real headset are unmeasured.

## Outstanding qualification

AR is still not offered in a review. Its panel needs two surveyed site references with declared accuracy and a live floor reading, and no take or review link supplies either. Physical headset and phone runs, field survey, physical drift and world-camera registration remain open in #384 and #385. Use the [headset and AR operator packet](devices/xr-operator-packet.md) for the headset run, and for AR once its view is mounted.

## Save an AR calibration observation

In the calibration panel, **Open AR** asks for a camera session. Then select two surveyed references, declare the intended use and choose **Calibrate** followed by **Use this alignment**. Expand **Calibration observations** and choose **Save observation**. The device retains the take ID, timestamp, 1:1 transform, floor frame, reference coordinates and units, provenance, baseline residual and any earlier alignment it supersedes. Each record has a `reference-only` qualification. A field checkpoint and its acceptance decision are separate evidence.

Enter or Space activates a focused control. Use Tab to move from **Open AR** through the reference choices, intended use, alignment actions and the **Calibration observations** disclosure. The same controls accept touch. **Open AR** leaves the 2D plan for the camera session when allowed. After denial, the plan and the saved history remain available. A reload or scope change does not restore an alignment from history. After tracking loss, **Realign** solves a new placement before another observation can be saved. The take receives no edits.

- The synthetic alignment is active and its saved observation is marked **Reference only**. [Desktop, 1440 × 900](evidence/ar-observation/desktop.png)
- The simulated camera refusal leaves the plan and saved record visible after reload, with no active placement. [Phone, 390 × 844](evidence/ar-observation/phone.png)
