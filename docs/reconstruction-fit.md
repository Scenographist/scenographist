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
- **F3 request.** `toAgentAssignment` maps a local request onto the local shape of S07's assignment (mock in #398). Recipe `native-calibrated-box-fit@1`, output `fit.json`. This is not S07's protocol, only an adapter to it.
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

- Physical benchmark: real photo, measured set and owned hardware. GPU memory and runtime are unmeasured.
- Tilted cameras, occlusion, rotated (yawed) boxes and objects that are not on the ground.
- A1/A2 take inputs, the G2 job (#379) and the S07 F3 assignment (#398) are stubbed locally until their owners publish them.
