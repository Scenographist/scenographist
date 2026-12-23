# Native calibrated fit (#31): local evidence

`shared/reconstruction/fit.ts` and `shared/reconstruction/evidence.ts` give an offline, model-free fit. It turns one calibrated photo and one binary mask per object into editable boxes. Tests: `worker/test/reconstruction-fit.test.ts`.

**Fixture result, not acceptance.** Every number below comes from synthetic masks rendered from authored boxes. No photo, camera, GPU or physical set was used, and the physical benchmark is still outstanding.

## What it reuses

| Need | Existing piece |
| --- | --- |
| Mask shape | binary H×W, as `gpu/sam3d/handler.py` `validate_masks` checks |
| Pose output | `worker/services/sam3d.ts` `hostOutputSchema` (v2, opencv frame) through `toHostObjects` |
| Scene ops | `hostToLayout`, then `applyLayoutOps`, with ids from `layoutObjectId(jobId, sourceId)` |
| Provenance | Every fitted box is `visual only`; nothing is marked as drawn or measured on site |

## Method (`ground-contact-box/1`)

1. **Validate the camera.** Intrinsics must use integer pixel dimensions. The focal length must be 0.1–20× the image width, which catches a value entered in mm instead of px. The principal point must lie inside the image. The camera must sit above the ground and be level (pitch 0); a tilted camera is refused.
2. **Find support points.** The lowest mask pixel in each column is a ground contact. Its ray meets the plane y = 0.
3. **Fit the box.** The front edge gives width and front distance. A visible side gives depth. The silhouette top, cut by the front face plane, gives height.
4. **Flag what one view cannot measure.** If no side face is visible, depth is not measured. If the camera is above the object's top, height is not measured. Each unmeasured dimension:
   - keeps an estimate with `measured: false`;
   - adds a line to `review[]`;
   - is not scored as a residual.
5. **Correct scale by hand.** `correctScale` takes one known measured length, then scales the whole fit about the camera's ground point. Source ids and measured flags do not change. An unmeasured dimension is refused as the reference.

## Evidence helpers

- **Released inputs.** A1/A2 are unpublished (#374, #363), so `stubTake` and `admitInput` stand in for them. `admitInput` admits only pinned, verified inputs whose SHA-256 and byte length match the take. It refuses quarantined, missing or changed bytes.
- **F3 request.** `toAgentAssignment` returns #398's merged `Assignment` type (`native/agent/protocol.ts`). Recipe `native-calibrated-box-fit@1`, output `fit.json`. It runs only through `executeLocally`. That local stand-in for the recipe step verifies each input's bytes and SHA-256, fits, and returns the agent's `FinalResult` shape. No control plane is contacted; F1 and F2 are still S06's local mocks.
- **Matching.** `matchObjects` matches by label plus nearest centre within 1 m. It reports precision, recall, missing labels, unmatched fits, translation error, angular error (yaw, wrapped) and per-axis residuals (null when unmeasured). A labelled object without a mask is reported missing; nothing is invented for it.
- **Run record.** `runRecord` records:
  - code revision (a git SHA is required) and algorithm;
  - data digest and take id;
  - metrics.

  GPU memory and runtime stay `null`, and hardware is `not-measured`. The `physicalBenchmark` field stays `outstanding`.

## Fixture numbers (800×600, f = 600 px, camera 1.2 m high, level)

| Object (truth w×d×h) | Fitted | Flags |
| --- | --- | --- |
| cabinet 1×0.6×2 | 1.008 × 0.547 × 2.000 | none |
| crate 0.8×0.8×0.8 | 0.795 × 0.787 × (0.864, unmeasured) | height: camera above top |
| column 0.4×0.4×3 | 0.378 × (0.5 default) × 3.000 | depth: no side face visible |
| lamp (no mask) | not fitted | reported missing |

- Precision is 1 and recall is 0.75.
- Translation error is ≤ 0.04 m for fully measured boxes and 0.076 m for the column; its centre rests on the default depth.
- When the camera height is entered as 1.0 m (truth 1.2 m):
  - mean measured residual is above 0.1 m and matching recall drops;
  - correcting from the cabinet's 2 m height gives scale 1.2;
  - residuals fall below 0.03 m and recall returns to 0.75.

## Not covered and pending

> **Historical notice (22 December 2026, #440).** "Owned hardware" on this page means
> hardware that Scenographist operates, including a rented machine.

- Physical benchmark: real photo, measured set and owned hardware. GPU memory and runtime are unmeasured.
- Tilted cameras, occlusion, rotated (yawed) boxes and objects that are not on the ground.
- A1/A2 take inputs, the G2 job (#379) and the S07 F3 assignment (#398) are stubbed locally until their owners publish them.

## Dec 12: calibrated reconstruction and integration readiness

Tests are in `worker/test/reconstruction-integration.test.ts` (16), and the 15 earlier tests still pass. Everything below uses synthetic masks rendered from authored boxes.

| Item | Where | What holds |
| --- | --- | --- |
| Second view | `fuseViews` | Camera B at x = 1.5 m measures the plinth's depth (0.50 m) where A sees it square-on. The asymmetric 1.2 × 0.5 × 0.8 m calibration block is recovered with width and depth unswapped. |
| Inconsistent poses | `fuseViews` | Views are compared on what each observes: x, front edge and measured dimensions, within 8 cm. If they disagree, the object keeps the first view's values, nothing is measured, and review says to check the poses. A camera height stated 0.2 m wrong is caught. |
| Side-face width | `FitOptions.minSideColumns` (6) | A side face only a few pixels wide no longer counts as a measured depth. One synthetic view measured 0.26 m for a 0.40 m column this way. |
| Hidden contacts, overlapping detections | `supportPoints` (occluder), `fitAll` | A column whose lowest pixel sits on another mask, or on the image's bottom edge, is hidden and never used. An object with hidden contacts claims no measured dimension. Each detection keeps its own source ID. |
| Unknown scale | `Camera.scale: "unknown"` | Nothing is measured. Observed sizes are marked `scaleOnly`. Once `correctScale` is given one true length, they become measured, and estimates stay estimates. |
| Spacing after scale correction | `correctScale` | With the camera height stated as 1.0 m instead of 1.2 m, the cabinet–crate spacing is 0.5 m short. After the correction it is within 5 cm. |
| World units | `worldBounds`, `worldLayoutObjects` | Bounds are declared in metres. **Finding:** the host layout path (`hostToLayout`) re-centres a result on the origin, keeping sizes and spacing but dropping world placement. A calibrated fit therefore goes through `worldLayoutObjects` into the existing `layoutAddOp`. |
| Residuals | `poseResiduals` in the run record | Translation and angle are recorded apart from per-dimension residuals. A dimension that was not measured has no residual. |
| Released inputs (S05) | `takeInputsFromPublication` | This is a test adapter over the take publication v1 (`shared/export/take-publication.ts`), which is the released take input on main today. Files are pinned by SHA-256 and treated as `quarantined` unless the caller names them verified (A2, #363, is unpublished). A1's full-fidelity manifest (#374) replaces this adapter. |
| Derived bytes | `deriveInput` | Transformed bytes record their transform, the source name and the source SHA-256. |
| Output identity | `fitOutput` | `scenographist.reconstruction-fit/v1` records units, project, take, take digest, scene revision and input digests. Each object is referenced as `project/take/source`. |
| Confidence | `Confidence` | A segmenter's confidence is carried when it is given. Otherwise it is `unavailable` with a reason and is never defaulted. A value outside [0, 1] is refused. |
| Authored features | `planFitApplication` | A fitted object whose ID exists, or that covers more than half of its own footprint with an authored object, is a conflict: the authored object is kept. Applying the same fit twice adds nothing. |
| Override | `planFitApplication({replace})` | An explicit override maps the fit onto the authored object with ordinary `move` and `resize` ops through `POST /api/scenes/:id/ops`. The object keeps its ID, name and notes. |
| Stale revision | Route test | A stale base revision gets 409. The scale-corrected fit stays local and unchanged, and re-planning on the new revision applies it. |
| Reproducibility | `runRecord` | The same code, data and inputs give the same canonical record and digest. |

**Still outstanding for a GPU benchmark** (`physicalBenchmark.requires`):

- an owner-approved, permitted photo of a measured set, with tape-measured labels;
- a run on owned hardware that records GPU memory and runtime;
- the A1 frozen take and A2 verification;
- for a learned reconstruction:
  - #150's cloud GPU rental approved;
  - a named GPU model and memory;
  - pinned weights with their licence and digest;
- a CPU run of this native fit on the same photos as the baseline.
