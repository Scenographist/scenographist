# Frozen VR and calibrated AR lifecycle checks

## Software qualification

- **#384** Request isolation covers rejected and delayed sessions, cancellation, runtime session end and hidden or blurred views. Poses from an inactive session cannot restore locomotion. A frozen snapshot and its origin remain the inputs during review. Exit and runtime end restore focus.
- **#385** Calibration passes survey anchors, the baseline and an independent checkpoint through the same leveled floor frame. The synthetic survey applies an eight-degree floor tilt and then checks zero heading and checkpoint error in the leveled frame. Non-finite measurements and degenerate floor normals are rejected. Cancelling a recalibration keeps the prior committed calibration. Hiding the page, replacing the take or ending the session removes live alignment confidence. Plan fallback remains usable.
- The automated XR cases use deterministic session doubles. Browser lifecycle behavior follows the WebXR session end event. [MDN XRSession end event](https://developer.mozilla.org/en-US/docs/Web/API/XRSession/end_event)

## Headset check on a frozen review link

Select a journey stop, then open **Headset review** with Enter, Space or a tap. The command palette also lists **Check headset support**. The disclosure shows the displayed take, selected visit and browser capability result. Tab moves from the disclosure to **Continue on screen**. Activate it to close the check and focus the selected stop or viewpoint. When no position is selected, focus returns to the scene viewport. The review link stays open at the same take and camera position.

The check asks the browser about support for `immersive-vr`. The browser fixture simulates an unavailable headset, a failed capability check and support for an immersive session. These cases exercise the flat-screen fallback. Live stereo rendering and physical headset checks remain part of the immersive player work.

- The unavailable status keeps the frozen Room B selection in the readiness panel, with keyboard focus on **Continue on screen**. [Desktop, 1440 × 900](evidence/frozen-review-headset/desktop.png)
- The failed capability check keeps the same take and visit visible and offers the same recovery by touch. [Phone, 390 × 844](evidence/frozen-review-headset/phone.png)

## Outstanding qualification

The immersive VR and AR entry adapters remain isolated from the review route. A normal review route still needs to mount the frozen stereo renderer, and AR still needs binding to the real review scene and site placement flow. Physical headset and phone runs, field survey, physical drift and world-camera registration remain open in #384 and #385. Use the [headset and AR operator packet](devices/xr-operator-packet.md) once those views are mounted.
