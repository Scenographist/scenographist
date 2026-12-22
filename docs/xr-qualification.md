# Frozen VR and calibrated AR lifecycle checks

## Software qualification

- **#384** Request isolation covers rejected and delayed sessions, cancellation, runtime session end and hidden or blurred views. Poses from an inactive session cannot restore locomotion. A frozen snapshot and its origin remain the inputs during review. Exit and runtime end restore focus.
- **#385** Calibration passes survey anchors, the baseline and an independent checkpoint through the same leveled floor frame. The synthetic survey applies an eight-degree floor tilt and then checks zero heading and checkpoint error in the leveled frame. Non-finite measurements and degenerate floor normals are rejected. Cancelling a recalibration keeps the prior committed calibration. Hiding the page, replacing the take or ending the session removes live alignment confidence. Plan fallback remains usable.
- The automated XR cases use deterministic session doubles. Browser lifecycle behavior follows the WebXR session end event. [MDN XRSession end event](https://developer.mozilla.org/en-US/docs/Web/API/XRSession/end_event)

## Outstanding qualification

The XR entries are isolated adapters. A normal review route still needs to mount the frozen stereo renderer, and AR still needs binding to the real review scene and site placement flow. No headset, AR phone, field survey, physical drift or world-camera registration was exercised. Keep #384 and #385 open for those acceptance checks.
