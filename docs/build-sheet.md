# Build sheet (#24, Deliverable 1)

A workshop drawing and cut list for one set piece, offered per object and only
for exact geometry. A person checks every dimension; nothing here calls a model
or a provider, enqueues a message or writes generation_jobs.

## Availability

| Object | Result |
| --- | --- |
| provenance `visual only` (generated) | `blocked` with the reason and "Rebuild as exact geometry" |
| provenance `exact`, kind `platform`, `stair` or `stepped_platform` | sheet, created on first read; the scene object is not changed |
| provenance `exact`, any other kind (for example `box`) | `unavailable` with the reason |

`platform` and `stair` use #7's blockout params from `shared/scene.ts`:
platform `{deckThickness}` (the deck; the frame fills the height below it) and
stair `{riser, going}` (steps = `stairSteps(height, riser)`, tread = going,
riser height = height / steps). `stepped_platform` (params `steps`,
`treadDepth`, `riserHeight`, `thickness`, overall size = object size) is #24's.

## Routes (session, owner only; other users get 404)

- `GET /api/scenes/:id/objects/:objectId/build-sheet` — the sheet (`state`
  `ready`, `blocked` or `unavailable`). If the object's kind, size, params or
  material changed since the piece was drawn, parts are regenerated and only the
  dimensions whose value changed reset to unchecked.
- `PATCH …/build-sheet/dimensions/:key` `{checked}` — records who checked and when.
- `POST …/build-sheet/rebuild-exact` `{size:{width,depth,height}, steps,
  treadDepth, riserHeight, thickness}` (metres, strict) — replaces the object,
  same id and footprint position, floor kept, as one `remove`+`add` batch through
  `writeScene` with origin `drawn` (source `build-sheet`); the server derives
  `exact`. Zero steps, riser x steps > height, tread x steps > depth, or a
  thickness too large return 400. Scene-graph violations (409/422, including
  #7's `object-locked` and `structure-locked`) are returned unchanged. Free: a
  template rebuild has no provider call and no row in the #9 price table; the
  sheet carries `rebuildCost {credits: 0, unit: "credits", label: "free"}` and
  the form's cost line reads "free".
- `GET …/build-sheet.csv` — cut list, mm. Line 1 states `Geometry: exact` or
  `visual only`; line 2 lists unchecked dimensions (`(UNCHECKED)`) or `none`.
- `GET …/build-sheet.pdf` — page 1: front, side and plan views at scale with
  dimensions in mm (`*` = unchecked) and an isometric (shrunk and labelled "not
  to scale" when it would not fit); page 2: the exploded view (#33), an
  isometric of the exact primitives pulled apart along the axis their centres
  spread most (a deck lifts off its frame, stair steps separate along the run;
  the spacing is not a dimension) and every cut-list part laid flat at scale
  with a balloon carrying its part number and quantity, at the sheet's scale or
  the next standard scale that fits A3 (keyword `exploded-scale:`); page 3+:
  the cut list with numbered parts,
  total sheet material and estimated weight. Every page has the title block:
  scene, piece, date drawn, take, unchecked count, scale and EXACT / VISUAL ONLY.
  Scale is 1:20 when page 1 fits A3, else the next standard scale; the title
  block states the scale used. The take is the scene's latest take (#10), empty
  when there is none. PDF keywords repeat `provenance:`, `scale:`, `take:` and
  each `unchecked-dimension:<key>`.
- `GET …/build-sheet.step` (#33) — for an exact piece, a STEP AP214 file
  (`model/step`): one `MANIFOLD_SOLID_BREP` per exact template primitive, named
  after it, in millimetres with Z up (file X = width, Y = front to back,
  Z = up; nothing is mirrored). It is written in the Worker by
  `worker/services/buildsheet/step.ts`: template primitives are axis-aligned
  boxes, so six planar faces each need no CAD kernel and no provider, and cost
  nothing. The header's `FILE_DESCRIPTION` names the scene, piece, take and the
  unchecked-dimension count. The solids are the assembled masses (deck, frame,
  steps), not individual cut parts; the cut list and the drawing remain the
  workshop's source for parts. A piece that is not exact gets 404
  `{available:false}` with the reason. The sheet's `step` field says which.

## Templates and assumptions

Pure functions in `worker/services/buildsheet/templates.ts`. Sheet material is
18 mm plywood unless the object's material names plywood, MDF, timber,
aluminium or steel. Densities (kg/m³): plywood 600, MDF 750, timber 500,
aluminium 2700, steel 7850 (global; per-scene is an open question). Sheets are
2440 x 1220 mm; the sheet count is area / sheet area rounded up, with no nesting
or offcut allowance. The parametric source shown is the template name and
params as JSON.

## PDF writer

pdf-lib through `shared/export/drawing.ts` (#15), the product's single PDF
writer. `worker/services/buildsheet/views.ts` builds the views as shapes in
metres; `drawing.ts` writes the drawing and cut-list pages with the shared
`drawingPdf` and `tablePdf` and joins them with pdf-lib.

## Handoff packages

`worker/services/buildsheet/register.ts` registers contributor
`build-sheet-cut-lists` with the #20 Stage pack: one `cut-lists/<object>.csv`
per build piece in the scene, fidelity from the piece.

## Validation

STEP output was read back with OpenCASCADE (the `cadquery-ocp` Python
bindings, outside the repository) for a platform (4.0 m x 3.0 m x 1.0 m), a stair
(1.2 m x 1.5 m x 1.0 m) and a three-step stepped platform (2.0 m x 2.4 m x 1.2 m),
as served by `GET …/build-sheet.step`: every file loaded as one root with one
solid per primitive and six faces per solid, `BRepCheck_Analyzer` reported a
valid shape, the volume equalled the sum of the primitives exactly (for
example 12,000,000,000 mm³ for the platform, which also shows the faces point
outward), and the bounding box equalled the piece's overall size in mm.
`worker/test/buildsheet.test.ts` checks the structure (units, solid and face
counts, edge senses, every reference resolving) on every run. Not yet tried:
opening the files in a commercial CAD package (Fusion, SolidWorks, Rhino).

## Outstanding

> **Historical notice (22 December 2026, #440).** Zoo is no longer the waiting route for
> pieces without a template. Decision D1 in the register of #439 rules out hosted model,
> CAD and generation services. See the native parametric parts in #41.

- Text-to-CAD for pieces with no template (Zoo) stays blocked. As of
  2026-12-07 Zoo's API spec has no REST endpoint that creates a text-to-CAD
  job: generation runs over the `GET /ws/ml/copilot` websocket and returns KCL
  only, which then needs Zoo's engine to export STEP. Zoo's terms and pricing
  pages could not be read from this environment, so output ownership, resale
  through a third-party product and the per-call cost are unconfirmed. See
  `docs/providers.md`.
- Claude Design prompt 17 artboards were not produced (#34).

## Custom parts without a template (#41)

The separate [restricted CAD preview and STEP API](custom-cad.md) accepts explicit
parametric specifications. Its exports are unreviewed, do not alter scene
provenance and are not yet integrated into the template build-sheet workflow.
