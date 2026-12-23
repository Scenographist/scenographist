# Calibrating a venue plan by hand

In Advanced Studio, with nothing selected, open **Calibrate venue plan** in the Inspector (#558). The rules are in `shared/lens/experience/venue-calibration.ts` (#735); this view does not change them.

1. Choose the plan file. It is read in the browser and never uploaded. The picture shown is a redrawn PNG, so scripts inside an SVG plan cannot run. The scene keeps its name, SHA-256 fingerprint, survey date, marks and areas.
2. State what the measurements are for and the largest error allowed. The first check fixes both. Changing either clears the checkpoint's site reading.
3. Mark Reference A, Reference B and a checkpoint on the plan, then enter where each was measured on site. The references set the scale and always fit. Only the checkpoint tests the plan.
4. Mark areas as measured, inferred or not observed. A measured area needs a mark inside it. Lengths are given only inside one.

| Case | What happens |
| --- | --- |
| Checkpoint error above the limit | Rejected for measuring. It can still be saved as a picture. |
| A file with a different fingerprint | Treated as a new scan. Marks and areas are cleared after the operator agrees. |
| Unreadable file | Entries are kept and the file can be chosen again. |
| PDF or unsupported picture | No preview. Positions can be typed. |

A new scan does not alter the saved calibration until it is saved, and earlier takes keep their own. Unsaved entries stay in the browser tab. The plan file has to be chosen again after closing the window or reloading.

An operator can still retype a checkpoint reading after a rejection, so a calibration is only as honest as its survey. No real venue has been surveyed with this view.

To undo, use Studio Undo or revert the change. Existing scenes without a calibration are unaffected.
