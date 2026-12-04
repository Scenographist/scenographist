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

`platform` and `stair` are registered in `shared/scene.ts` with permissive params
until #7 lands its own definitions; `stepped_platform` (params `steps`,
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
  thickness too large return 400. Scene-graph violations (409/422, lock rules
  once #7 adds them) are returned unchanged. Free: no credits.
- `GET …/build-sheet.csv` — cut list, mm. Line 1 states `Geometry: exact` or
  `visual only`; line 2 lists unchecked dimensions (`(UNCHECKED)`) or `none`.
- `GET …/build-sheet.pdf` — A3 landscape: front, side, plan with dimensions in
  mm (`*` = unchecked), isometric, exploded with numbered parts, cut list with
  total sheet material and estimated weight, and a title block (scene, piece,
  date drawn, scale, take, geometry). Scale is 1:20 when the views fit A3, else
  the next standard scale; the title block states the scale used.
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

`worker/services/pdf.ts` is a minimal hand-written PDF 1.4 writer (lines,
rectangles, Helvetica text), with no dependency. The PDF writer choice belongs
to lens-film (#15): #15 adopts or replaces this module, and it stays the single
PDF module in the Worker.

## Handoff packages

`worker/services/buildsheet/register.ts` registers contributor
`build-sheet-cut-lists` with the #20 Stage pack: one `cut-lists/<object>.csv`
per build piece in the scene, fidelity from the piece.

## Outstanding

- Deliverable 2 (text-to-CAD provider, STEP files, cost confirmation) is blocked
  on the provider-terms row and the dress (#9) adapter interface.
- Take name is empty until takes (#10) exist.
- Claude Design prompt 17 artboards were not produced.
