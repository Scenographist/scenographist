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
  to scale" when it would not fit); page 2+: the cut list with numbered parts,
  total sheet material and estimated weight. Every page has the title block:
  scene, piece, date drawn, take, unchecked count, scale and EXACT / VISUAL ONLY.
  Scale is 1:20 when page 1 fits A3, else the next standard scale; the title
  block states the scale used. The take is the scene's latest take (#10), empty
  when there is none. PDF keywords repeat `provenance:`, `scale:`, `take:` and
  each `unchecked-dimension:<key>`.
- `GET …/build-sheet.step` — 404 `{available:false}` with the reason.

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

## Outstanding

- Deliverable 2 (text-to-CAD provider, STEP files, cost confirmation) stays
  blocked: `docs/providers.md` has no confirmed CAD provider. Its Zoo
  text-to-CAD row is **unconfirmed** (terms not read at source, no per-request
  price, no REST create endpoint).
- The exploded view is not drawn; parts are numbered in the cut list.
- Claude Design prompt 17 artboards were not produced.
