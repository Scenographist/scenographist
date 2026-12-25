# Saved native CAD parts and STEP handoff

In Studio, open Parametric CAD in the scene Inspector to enter an explicitly dimensioned part. Preview before applying it. Select a CAD part to edit its recipe or restore an earlier revision. Restoring a later recipe redoes the geometry change.

## Sketch a planar profile

Choose **Planar profile** in **Parametric CAD** to start from the notched panel, or select a saved v2 part to open its sketch. Edit the outer vertices with U and V coordinates in millimetres. The drawing follows the selected row and marks crossing edges with a dashed line. The numbered edge message is available without the drawing. **Add vertex** and **Remove vertex** open the loop, and **Close profile** adds the final edge back to the first vertex.

Use **Extrusion and pockets** to edit the thickness and existing pocket depths. The workplane and inner outlines carry forward from the recipe. Preview evaluates the draft, and Apply saves an accepted preview. If a preview fails, the saved solid remains available and the draft stays editable. **Reset sketch draft** returns to the saved dimensions, and **Recipe history** can restore a prior solid.

On a keyboard, Tab through vertex coordinates and use Enter on the profile actions and the extrusion disclosure. Touch users can use the same controls. In Chromium, a crossing outline and a 110 mm pocket on a 100 mm panel both preserved the saved 0.178 m³ solid. A 25 mm pocket saved at 0.181 m³ with the same workplane, profile and feature IDs. Restoring the earlier revision recovered the original recipe. [Desktop crossing edges](evidence/planar-cad-sketch/desktop.png) · [Phone pocket refusal](evidence/planar-cad-sketch/phone.png)

## Compare an opening on the canvas

Select the frame in perspective or from the Outliner, then choose **Edit opening**. This action is available for a saved rectangular V1 body with one named, enclosed, through-depth rectangular cut. Enter a width in the scene's units or add a unit suffix such as `2200 mm`. The focus order is the width field, **Preview opening**, **Apply opening** once enabled, then **Cancel**. Cancel and a successful save return focus to **Edit opening**.

**Preview opening** runs the solid evaluator and draws a tessellated comparison over the saved frame. The dashed line marks the saved edge, the solid line marks the proposed edge, and the vertical bracket marks the fixed height. The Inspector states the change and the unchanged outside dimensions. On a phone, tap **Viewport** to compare the edges and **Inspector** to resume editing the same draft.

Invalid widths keep the saved frame and the last valid comparison. If the scene revision changes before Apply, use **Recheck opening** to compare the retained width against the current revision. **CAD details** expands the recipe, stored volume and history below the edit controls. **Restore** in that history saves an earlier recipe as a new revision. These actions stay in Studio. On a phone, the **Outliner**, **Viewport** and **Inspector** tabs switch the visible panel.

The synthetic display frame is centred at `(0, 1, 0)` m. The opening goes from 2.00 m to 2.20 m, the fixed height is 1.50 m, and the exterior stays 3.00 × 2.00 × 0.10 m. The evaluated volume goes from 0.300 m³ to 0.270 m³. [Fixture dimensions #543](https://github.com/Scenographist/scenographist/issues/543) · [Fixture placement #557](https://github.com/Scenographist/scenographist/issues/557)

The captures show the pending comparison. [Desktop 1440 × 900](evidence/cad-opening-preview/desktop.png) · [Phone Inspector 390 × 844](evidence/cad-opening-preview/phone-inspector.png) · [Phone Viewport 390 × 844](evidence/cad-opening-preview/phone-viewport.png)

## Apply and restore through the API

The owner-scoped `/api/scenes/:id/cad-parts/preview` and `/native-preview` routes evaluate explicit dimensions without editing the scene or running a provider. Use their returned recipe for `POST /api/scenes/:id/cad-parts/apply`. The request carries an operation ID and current scene revision, with an object ID for an edit. Repeat the same request after an interrupted response to retrieve its receipt. If the scene revision changed before an operation committed, reload and preview the edit against the new revision.

The scene stores the recipe, evaluated cubic metres, stable feature identities and independent recipe and display-mesh SHA-256 digests. V1 saved cuts require explicit IDs. Edit the recipe to change geometry. Scene pose remains separately editable. The authored dimensions and evaluated solids require review, and the Studio mesh serves as a visual representation.

`GET /api/scenes/:id/cad-parts/:objectId/history` returns the latest 30 applied receipts. To restore a recipe, send its `restoreOperationId` and object ID with a fresh operation ID and current scene revision. The restore appends a receipt, preserving the original record.

Select the take and choose Download STEP package in Studio. `GET /api/takes/:id/native-cad/step` returns the frozen V2 or V3 assembly, its recipe and a manifest tracing the take, revision, occurrences, source feature IDs and digests. The STEP file declares millimetres. The manifest preserves the source scene frame in metres. Repeated instances share part definitions. The legacy V1 stateless STEP route remains available separately. The handoff is unreviewed and requires downstream validation for its intended use.

## Edit a round through-hole

Open **Parametric CAD** in the Studio inspector and choose **Round through-hole**. The diameter and centre fields use millimetres. U and V are coordinates on the plate's saved support plane. **Plate and display mesh** reveals the plate dimensions, maximum chord error and circle-segment budget. The preview stays in the inspector and reports the analytic diameter and minimum edge clearance separately from the display segments, triangle count and chord error.

Tab from **CAD input** through diameter, centre U, centre V and the disclosure, then to **Preview CAD** and **Apply CAD**. The fields and buttons also accept touch. Preview evaluates the draft and **Apply CAD** writes the accepted recipe. A tangent or out-of-bounds bore leaves the saved solid visible and disables **Apply CAD**. **Cancel hole draft** clears the rejected dimensions and returns focus to **Preview CAD**. Reopening the object shows the saved analytic dimensions and chord-error budget.

The offset plate fixture reports a 200 mm diameter and 100 mm minimum edge clearance at both tolerances. A 1 mm chord-error budget produces 23 circle segments and 200 triangles. A 0.1 mm budget produces 71 segments and 584 triangles. [Desktop preview](evidence/analytic-hole-editor/desktop.png) · [Phone tangent refusal](evidence/analytic-hole-editor/phone.png)
