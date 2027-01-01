# Package readiness (#140)

`GET /api/exports/:id/readiness` is a read-only report on one handoff package.
The Export sheet shows it under the file list once the package stops writing.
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
| `experience-packs` (#216): `experience/graphics-schedule.csv` | metres and degrees |
| `experience-packs` (#216): `experience/visitor-route.csv` | metres, square metres and seconds |
| `experience-power-av` (#219) | metres and watts |
| `build-sheet-cut-lists` | millimetres |
| `stage-drawings`, `film-plan`, `film-shotlist` | the scene's display units (metres, or feet and inches) |
| `film-shots` (#563): `previs/shot-list.csv` | metres, millimetres (lens) and frames |
| `models`, `models-fbx`, `models-usdz`, `engine-lods` | as generated, not rescaled |
| `world-splat` | as captured, not rescaled |
| `scene-materials` | no lengths |

A copied world plate is the raw capture: Studio's metric scale, ground offset, yaw and upright flip are not in the file. For each plate, the assumptions add one line naming the values that are not applied, from the frozen take's stored world params, for example "World Terrace scan is exported unplaced (previs/world/scan.ply): scale ×1.7, ground −0.42 m and yaw 30° are not applied" (#148 option C, `worldPlacementWarnings` in `worker/services/export/manifest.ts`). A plate whose params are all identity (scale 1, ground 0, yaw 0, upright flip off) gets no line. No file format changes.

`experience-packs` writes files in different units, so its units are set per file; any other file from it reads "not stated by the writer". A writer missing from this table reads "not stated by the writer". The report never guesses a writer's units.

### Readback check

`worker/test/readiness-readback.test.ts` writes the Stage, BIM, previs and
engine packs for one synthetic scene. The scene has an Experience preset, a
parented fixture and a generated mesh. The test writes each pack under metric
and then imperial display units, and reads every stored file back:

- **CSV header suffixes** (`(m)`, `(m2)`, `(s)`, `(W)`, `(deg)`) must name
  exactly the units readiness reports for that file.
- **Drawings** label their scale bar in the display unit (`m` or `ft`). The
  stand drawing also says `Units: metres` or `Units: feet and inches`.
- **Exchange files** must declare their units in the file itself: DXF
  `$INSUNITS 6`, USD `metersPerUnit = 0.01` and `upAxis = "Y"`, IFC
  `.METRE.`, glTF `extras.units` and `upAxis`, the MVR's millimetre world
  matrices, and the plan JSON's `units: "m"`.
- **Display independence:** exchange files are identical under metric and
  imperial, apart from the stated scene revision. MVR UUIDs are minted per
  write, so the MVR scene description is compared without them.
- **Default and flat MVR** are written as separate packages. Both are in
  millimetres, and both keep the generated chair visual only. Only `rig.mvr`
  differs between them: the fixture is local to its truss in the default and
  in world coordinates when flat.
- **File states:** an Experience file reads pending before writing, ready
  after, and expired once its stored object is gone; its download then
  returns 404.

## Expiry and deleting (#1098)

No package expires unless `EXPORT_PACKAGE_LIFETIME_DAYS` is set. How long to keep one is
an owner decision, so it is unset. When it is a whole number of days, a package made from
then on gets a date. Older packages never do.

- `expiry` in the status, readiness and history answers holds `at` (the date or `null`),
  `expired`, and `held`.
- The hourly job removes the files of a package past its date. The package stays in the
  list with its date, and its downloads answer 404. Running the job again changes nothing.
- A package with a receipt that nobody revoked, or with an open [link](package-links.md), is held: it does not expire. Whether that
  is the right rule is an owner decision too.
- A package of a scene in Recently deleted is left alone until the scene is restored or
  deleted for good.

`DELETE /api/exports/:id` removes a finished package with its files and receipts. If a
receipt is still current, or a link is still open, it answers 409 with `reason: "package_in_use"`, and only
`?confirm=true` deletes it. A package that is still being written has to be cancelled
first. The deletion is noted in the [withdrawal record](withdrawal-record.md) when that is on.

A file of a package that has not expired still reads `expired` when its stored object is
missing, for example after a manual delete.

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

## Export sheet (#140)

The Export sheet asks for the destination first. Stage, Engine, Previs and BIM
are one-word choices, and the scene's discipline marks one as recommended and
preselects it (stage → Stage, film → Previs, game → Engine, architecture and
interior → BIM). ← → (and Home/End) move the choice and re-plan. **Export from**
names the source: the live scene, or any saved take. **Takes › Export…** opens
the sheet on that take. The list marks the Current, Approved and Latest takes.
The default view then shows these lines:

- **Recipient.** Packages are downloaded by their owner and sent to no one, so
  this reads "Not named". No recipient is stored.
- **Take.** The live scene and its revision, frozen when Export runs, or the
  chosen take, already frozen, sent as `options.takeId`. A take's box, object
  count and exclusions come from its own snapshot, and Export waits until that
  snapshot is read. The source stays the same while the destination changes, so
  one frozen take can go to all four, and the sheet names the destinations
  already written whole from it, with the engine; their options may differ.
- **Count.** The plan's files, exact and visual-only, the scene's objects, and
  how many objects the options exclude.
- **Blockout.** The plan's own note on objects that are still blockout, when
  there are any.
- **Not checked.** Whether the receiver's program opens it; for Stage and BIM
  also loads, fixings, exits and local rules.
- **Blocking.** Exactly one reason or "None". The order is: a plan the server
  refused, a pack with nothing to write, then an exclusion not yet confirmed.

**Export** writes the live scene without saving a take. Beside it, **Save as
Take N and export it** saves the scene first and exports that take, so the
package can have a receipt. When the scene still matches its current take the
button reads **Export as Take N** and saves nothing; a new scene title counts as a
change, because the package carries it. Before saving, the sheet
reads the current and the newest take again and uses one that already holds the
scene, so trying again after a lost reply does not save a second take
(`client/src/components/takes/working-take.ts`). It saves nothing while the last
edits are not on the server. If the take is saved and the export fails, the
sheet stays on that take.

**Share a link instead** closes the sheet and opens Share on the same take, or on
the scene as it is now ([review-links.md](review-links.md)).

**Check files** holds the units paragraph, the pack description, the plan notes,
the file table with each file's units (`shared/export/file-units.ts`, the same
table the readiness report uses), size and exact/visual-only geometry, and the
targets. It also holds receiving help for the pack's formats (#148, #362): how to
check the file in the receiving program, and which receivers have a dated record
in `docs/receiving/`. The build sheet has the same help for STEP. **Options**
holds the engine target, the pack options and Copy as curl.

When an option leaves objects out, the sheet names them and their parts
(`shared/export/omitted.ts`, the same function the Worker drops them with) and
states the consequence, outside Check files. Export stays disabled until the
user chooses **Keep excluded** or **Include them**. A different set of excluded
objects asks again.

After Export, **Delivery** lists three separate states. *Produced* is the
package status: a failed or cancelled package reads "Not produced", is partial
and is not offered as a ZIP. *Independently validated* and *Opened in a named
receiver* always read "not yet" here. The app runs no separate checker and
hears from no receiving application, and readiness is the app's own check. The
scene box is labelled a measurable box, not verified fabrication geometry.

The re-export path stays. Back keeps the destination, options and exclusion
choice, and Retry export and Export again resend the same request. The last
package written whole in the open sheet stays available as **Show package …**
after a later package fails or is cancelled. Focus moves to Retry export when a
package fails.

Closing the sheet keeps the destination, engine, options and exclusion choice for
that scene until the page is reloaded. It does not keep the source or the
package: the next opening starts from the live scene, and an old ZIP is never
offered as the current export. A kept exclusion covers only the objects and the
source it was given for; a different set or source asks again.

### Earlier packages

The sheet lists the scene's packages under **Earlier packages**, from
`GET /api/scenes/:id/export-history` (`docs/handoff-packages.md`), read when the
sheet opens and when a package settles. Each row gives the destination, the
frozen source, whether it was produced, the date, and any written file that is no
longer stored. The newest package that is whole and still stored is marked **Last
valid**. **Open** shows that package again, labelled as an earlier one, with its
files, readiness and ZIP. **Export again with these settings** takes its
destination, options and source back to the sheet, where planning and exclusions
are checked as for any new export.

## Receipts

A finished package made from a saved take can have a receipt (#559, #543): who
it is for, its digest, the files, what the writers do not support, and the
checks people recorded. "Independently validated" and "opened in a named
receiver" stay "not yet" until such a check is recorded and still holds, and
then they quote it. They speak for the receipt shown: when the package has other
receipts, or the receipts are not read, the sheet says that instead of "no
checker has run". Text typed in a receipt form stays until it is accepted or the
page is reloaded. The app verifies nothing by itself, and issuing a receipt
sends nothing. On a server without the receipts route the sheet says that
receipts are not available. A package made from the live scene cannot have one.
