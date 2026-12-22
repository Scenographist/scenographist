# Saved native CAD parts and STEP handoff

In Studio, open Parametric CAD in the scene Inspector to enter an explicitly dimensioned part. Preview before applying it. Select a CAD part to edit its recipe or restore an earlier revision. Restoring a later recipe redoes the geometry change.

The owner-scoped `/api/scenes/:id/cad-parts/preview` and `/native-preview` routes evaluate explicit dimensions without editing the scene or running a provider. Use their returned recipe for `POST /api/scenes/:id/cad-parts/apply`. The request carries an operation ID and current scene revision, with an object ID for an edit. Repeat the same request after an interrupted response to retrieve its receipt. If the scene revision changed before an operation committed, reload and preview the edit against the new revision.

The scene stores the recipe, evaluated cubic metres, stable feature identities and independent recipe and display-mesh SHA-256 digests. V1 saved cuts require explicit IDs. Edit the recipe to change geometry. Scene pose remains separately editable. The authored dimensions and evaluated solids require review, and the Studio mesh serves as a visual representation.

`GET /api/scenes/:id/cad-parts/:objectId/history` returns the latest 30 applied receipts. To restore a recipe, send its `restoreOperationId` and object ID with a fresh operation ID and current scene revision. The restore appends a receipt, preserving the original record.

Select the take and choose Download STEP package in Studio. `GET /api/takes/:id/native-cad/step` returns the frozen V2 or V3 assembly, its recipe and a manifest tracing the take, revision, occurrences, source feature IDs and digests. The STEP file declares millimetres. The manifest preserves the source scene frame in metres. Repeated instances share part definitions. The legacy V1 stateless STEP route remains available separately. The handoff is unreviewed and requires downstream validation for its intended use.

## Edit a round through-hole

Open **Parametric CAD** in the Studio inspector and choose **Round through-hole**. The diameter and centre fields use millimetres. U and V are coordinates on the plate's saved support plane. **Plate and display mesh** reveals the plate dimensions, maximum chord error and circle-segment budget. The preview stays in the inspector and reports the analytic diameter and minimum edge clearance separately from the display segments, triangle count and chord error.

Tab from **CAD input** through diameter, centre U, centre V and the disclosure, then to **Preview CAD** and **Apply CAD**. The fields and buttons also accept touch. Preview evaluates the draft and **Apply CAD** writes the accepted recipe. A tangent or out-of-bounds bore leaves the saved solid visible and disables **Apply CAD**. **Cancel hole draft** clears the rejected dimensions and returns focus to **Preview CAD**. Reopening the object shows the saved analytic dimensions and chord-error budget.

The offset plate fixture reports a 200 mm diameter and 100 mm minimum edge clearance at both tolerances. A 1 mm chord-error budget produces 23 circle segments and 200 triangles. A 0.1 mm budget produces 71 segments and 584 triangles. [Desktop preview](evidence/analytic-hole-editor/desktop.png) · [Phone tangent refusal](evidence/analytic-hole-editor/phone.png)
