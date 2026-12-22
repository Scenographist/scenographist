# Frozen VR and calibrated AR lifecycle checks

## Software qualification

- **#384** Request isolation covers rejected and delayed sessions, cancellation, runtime session end and hidden or blurred views. Poses from an inactive session cannot restore locomotion. A frozen snapshot and its origin remain the inputs during review. Exit and runtime end restore focus.
- **#385** Calibration passes survey anchors, the baseline and an independent checkpoint through the same leveled floor frame. The synthetic survey applies an eight-degree floor tilt and then checks zero heading and checkpoint error in the leveled frame. Non-finite measurements and degenerate floor normals are rejected. Cancelling a recalibration keeps the prior committed calibration. Hiding the page, replacing the take or ending the session removes live alignment confidence. Plan fallback remains usable.
- The automated XR cases use deterministic session doubles. Browser lifecycle behavior follows the WebXR session end event. [MDN XRSession end event](https://developer.mozilla.org/en-US/docs/Web/API/XRSession/end_event)

## Outstanding qualification

The XR entries are isolated adapters. A normal review route still needs to mount the frozen stereo renderer, and AR still needs binding to the real review scene and site placement flow. No headset, AR phone, field survey, physical drift or world-camera registration was exercised. Keep #384 and #385 open for those acceptance checks.

## Save an AR calibration observation

In the calibration panel, **Open AR** asks for a camera session. Then select two surveyed references, declare the intended use and choose **Calibrate** followed by **Use this alignment**. Expand **Calibration observations** and choose **Save observation**. The device retains the take ID, timestamp, 1:1 transform, floor frame, reference coordinates and units, provenance, baseline residual and any earlier alignment it supersedes. Each record has a `reference-only` qualification. A field checkpoint and its acceptance decision are separate evidence.

Enter or Space activates a focused control. Use Tab to move from **Open AR** through the reference choices, intended use, alignment actions and the **Calibration observations** disclosure. The same controls accept touch. **Open AR** leaves the 2D plan for the camera session when allowed. After denial, the plan and the saved history remain available. A reload or scope change does not restore an alignment from history. After tracking loss, **Realign** solves a new placement before another observation can be saved. The take receives no edits.

- The synthetic alignment is active and its saved observation is marked **Reference only**. [Desktop, 1440 × 900](evidence/ar-observation/desktop.png)
- The simulated camera refusal leaves the plan and saved record visible after reload, with no active placement. [Phone, 390 × 844](evidence/ar-observation/phone.png)
