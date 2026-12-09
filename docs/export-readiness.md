# Package readiness (#140)

`GET /api/exports/:id/readiness` is a read-only report on one handoff package.
The Export dialog shows it under the file list once the package stops writing.
It is owner only and returns 404 to anyone else, like the other package routes.

## What it reads

Everything comes from what the package froze when it was created:

- `export_packages.snapshot` gives the scene title and revision.
- `options.takeId` gives the source take. The take row supplies its number, name and `scene_revision`.
- `kind`, `options.target` and the other pack options give the destination.
- The `export_files` rows are the manifest: path, writer, fidelity and status.

Two values are recomputed rather than stored:

- **Storage.** Each written file's R2 object is checked with `HEAD`.
- **Assumptions.** These are the plan warnings plus the option warnings, re-planned from the frozen snapshot with the package options. This is what the writers saw at write time.

The route writes nothing: no rows, no R2 objects, and no package `updated_at`.

## Fields

| Field | Meaning |
| --- | --- |
| `source` | Scene id, title and revision of the frozen snapshot. `take` is `null` for the live scene, otherwise `{id, number, name, revision, available}`. A deleted take reads `available: false` and adds a blocker. The frozen snapshot is still the source. |
| `destination` | Pack, engine target, the built-in formats present in the manifest, and the non-default pack options. |
| `units` | Scene units (metres, Y up) and the display units the drawings use. Each file row also carries its writer's output units. |
| `counts` | Taken from the manifest rows. `exact` and `visualOnly` equal the manifest's fidelity counts. `ready`, `expired`, `failed`, `cancelled` and `pending` count file states. |
| `objects` | Drawn objects in the snapshot. `proxies` lists every drawn object that is not exact, including every generated mesh, with the reason. |
| `files[].state` | Each file is in one of these states:<br>• `ready`: written and stored.<br>• `expired`: written, but the R2 object has gone and the download answers 404.<br>• `failed`: the writer failed, with the writer's error.<br>• `cancelled`: the package was cancelled before the file was written.<br>• `pending`: not written yet. |
| `ready` / `blockers` | `ready` is true only when the package succeeded and every file is `ready`. Otherwise `blockers` says why in plain sentences. |

A mesh writer (`models`, `models-fbx`, `models-usdz` or `engine-lods`) is always reported visual only, even if a row claimed otherwise. Planning already enforces this. Files that draw a generated object keep the fidelity their writer gave them; for example, the rig MVR is visual only when any visible object is.

## Per-writer units

| Writer | Units |
| --- | --- |
| `usd-previs`, `usd-cameras-lights` | centimetres, Y up |
| `dxf-stage`, `dxf-bim`, `ifc` | metres, Z up |
| `stage-mvr` | millimetres, Z up |
| `glb-engine`, `engine-collision`, `engine-manifest` | metres, Y up |
| `schedule` | metres |
| `experience-plan` | metres, X/Z plan (Y up) |
| `experience-packs` (#216): `experience/stand-drawing.pdf` | the scene's display units (metres, or feet and inches) |
| `experience-packs` (#216): `experience/graphics-schedule.csv` | metres |
| `experience-packs` (#216): `experience/visitor-route.csv` | metres and seconds |
| `experience-power-av` (#219) | metres, watts and degrees |
| `build-sheet-cut-lists` | millimetres |
| `stage-drawings`, `film-plan`, `film-shotlist` | the scene's display units (metres, or feet and inches) |
| `models`, `models-fbx`, `models-usdz`, `engine-lods` | as generated, not rescaled |
| `world-splat` | as captured, not rescaled |
| `scene-materials` | no lengths |

`experience-packs` writes files in different units, so its units are set per file; any other file from it reads "not stated by the writer". A writer missing from this table reads "not stated by the writer". The report never guesses a writer's units.

## "Expired" today

Export files have no expiry or R2 lifecycle rule yet. A file reads `expired` only when its object is missing from R2, for example after a manual delete or a future lifecycle rule. Review links have their own expiry (`docs/review-links.md`).

## Tests

- `worker/test/export-readiness.test.ts` runs on the #140 fixture: a dimensioned plinth, a fixture rotated (−40°, 30°, 0°), and a generated chair. It checks:
  - manifest-equal counts and file fidelity;
  - the chair listed only as a visual proxy;
  - per-file units for the stage pack;
  - take source and revision, including a deleted take;
  - a failed download (the mesh removed before writing);
  - an expired file (the R2 object removed after writing);
  - owner-only access, and that the route writes nothing.
- `client/src/components/export/package-readiness.test.tsx` covers the panel's ready, failed and expired states and the retry of a failed read.
