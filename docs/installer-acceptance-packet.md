# Installer acceptance packet (#140, #47, #148)

This packet lists outputs the owner compared for the installer decisions. Each row below was read back from stored package files, not from the scene in memory. The owner's choices are recorded in [Owner decisions](#owner-decisions-2026-12-10); the option tables below are kept as the record of what was compared.

The fixtures are synthetic. No provider, device, receiving app or site survey was used.

| Source | Test |
| --- | --- |
| Three-room frozen take, re-run on main `9698583` | `worker/test/experience-installer-rooms.test.ts` (#298): all three tests, including archive, file-link and readiness egress |
| Power point stored as installation + notes | `worker/test/experience-power-point.test.ts` (#293, merged) |
| World placement | `worker/test/world-export-placement.test.ts` (#268, merged), probed with scale 1.7, ground −0.42 m and yaw 30° |

## Owner decisions (2026-12-10)

| Question | Decision | Where |
| --- | --- | --- |
| §1 Schedule `Y (m)` | **B.** Append `Bottom (m)` (= Y − height/2) as the last column of both the graphics and the Power/AV schedule. Earlier columns keep their positions; packages already written are unchanged. | #298 (merged) |
| §2 Power point | **(i)** Keep installation + notes. No schema change. | Nothing to change (#293) |
| §3 World placement | **C.** One readiness assumption names each world exported unplaced, with the values not applied. No file-format change. | #317 (merged) |
| Installer sheet disclosure | **(a)** Take number + Stop ID only, as today. | Nothing to change |
| Expired per-file link | Keep the 404, with the message from #307 (merged). | Nothing to change |
| Per-file download names | Keep bare file names. | Nothing to change |
| Failed file writes | Keep re-export; no automatic retry of a writer failure. | Nothing to change |

## #140 acceptance rows and their evidence

Each row of the #140 acceptance checklist has a test on main `9698583`. The boxes on the issue are left for the owner to tick.

| #140 acceptance row | Test on main |
| --- | --- |
| The view's counts match the package manifest. | `export-readiness.test.ts`, "matches the manifest counts and keeps the generated mesh a visual proxy" |
| A generated mesh is listed as a visual proxy and never as exact. | the same test, plus "never reports a mesh writer exact, even if a row claims it"; `experience-closure.test.ts` lists the generated chair as the only proxy |
| The visitor route sheet lists zones in the same ordered ids as the saved route. | `experience-packs.test.ts`, "lists route-sheet stops in the same ordered stop and zone ids as the saved route"; `experience-installer-rooms.test.ts` holds that order in the frozen take after the draft is reordered |
| The graphics schedule CSV has one row per graphic surface and parses with a standard CSV reader. | `experience-packs.test.ts`, "writes one graphics-schedule row per graphic surface that parses with a standard CSV reader". It reads the file with the worker's own `parseCsv`. Independently, the `export-parsers` CI job reads all three experience CSVs with CPython `csv` against the stored scene and refuses six corruptions (`scripts/export-validation/experience.py`, #344) |
| Every power/AV schedule row carries an evidence state; none defaults to measured. | `experience-power-av.test.ts`, "writes one row per relevant saved device with explicit units and evidence", "never shows stale, generated or unbound geometry as measured" and its negative controls |
| The stand drawing PDF states its units and the revision of the source take. | `experience-packs.test.ts`, "states units and the source take revision on the stand drawing PDF" |

**H3 (11 December): plan and openings from one take, across takes A and B.** `arch-sheets-takes.test.ts` puts two partitions with doors and a window between the three rooms, then freezes take A. It then moves a wall 0.5 m, widens a door from 1.0 to 1.2 m, swaps two stops and freezes B. From the stored BIM packages:
- `bim/opening-schedule.csv` joined by Opening ID shows exactly those edits (door width; the moved openings' X), and each file names its own take.
- `bim/plan.pdf` states its units and source take, and dimensions both 12 m partitions.
- The route sheets keep A's order and B's swap.
- A exported again after B is the same text.
- **Plan geometry, read from the PDF's vectors (13 December, #492).** `worker/test/pdf-vectors.ts` interprets the stored sheet's content stream (paths, fills, line widths, text positions) without the product's drawing code. `worker/test/arch-sheet-oracle.ts` takes the walls (the filled rectangles) and the openings (rectangles outlined across a wall), converts page points to metres at the scale the sheet states, checks the scale bar's one-metre ticks against that scale, and compares positions and sizes with the take's scene objects to 1 mm. Stored sheets for A, B and A again match their own take: partitions 8.50 m apart and a 1.00 m door in A, 8.00 m and 1.20 m in B. The label (units and source take) is a separate check on the sheet's text. Take A's stored linework under take B's label has exactly take B's text and is refused for `wall spacing` and `door width`; take B's linework under take A's label passes geometry and is refused for `source label`. 8 wall moves and 6 door-end moves in the stored sheet, from 2 mm to 0.5 m, are each refused.
- **Schedule, every column (13 December, #493).** The same oracle recomputes all 17 columns of each opening's row from the scene and compares them with the stored CSV, read by its own CSV reader; a missing, extra or repeated row, or rows out of order, is refused. Altered copies of take B's stored schedule: X 3.25 instead of 3, a 1.4 m door instead of 1.2 m and a repeated door row are each refused by name, as are all 51 single-cell changes (3 rows × 17 columns), 6 repeats, 3 removals and 3 added rows.
- **After review (13 December, #492, #493).** The plan check now also compares which way round each wall and opening lies (`wall orientation`, `opening orientation`: a rectangle turned 90 degrees about its own centre has the same centre and sides). Every solid stroked rectangle on the sheet has to be one of: a wall's outline on its fill (exactly one per wall, `wall outline`), an opening across a wall, or an object of the scene drawn where the scene has it (`object outline`); anything else, including a closed outline that is not a rectangle, is `stray outline`. A separate check, `planSwingProblems`, reads door or window, hinge end and swing side from the dashed door swings (`opening type`, `door hinge`, `door swing`, `stray swing`). The label must be the subtitle's last two whole parts, with no other `Units:` or `Source:` before them. Altered copies of take B's stored sheet, each refused for the named reason: 3 openings and 2 walls turned in place; 8 wall outlines moved off their fill, a wall outline removed or drawn twice, 9 extra outlines (a 12 m partition at take A's position and elsewhere, door-sized outlines off the walls, a triangle); each of the 4 other objects moved and removed; 10 swing changes (removed, other hinge end, other side, doubled, on the window, on nothing); 4 subtitles that only end like take B's label. In the schedule, each of the 5 other orders of the three rows is refused for `row order`.
- Limits of the oracle: unrotated walls, openings and other drawn objects; walls and other objects of exact provenance (solid linework); an explicit door/window type; each opening wholly inside its host wall. It throws on anything else. It does not decide the `Fit` tolerance. Not measured on the plan: room outlines (dashed), dimension strings and the title rule (open lines; only the scale bar is measured), and where any text sits. Door swings are read at their hinge and their two leaf ends, not along the arc between them.
- In `bim/scene.ifc` (IFC4), a wall that hosts an opening is a bounding-box proxy, with no `IfcRelVoidsElement` and no `IfcOpeningElement`. That is a semantic loss for an opening, stated in the file's ExportNotice. Exports made since 23 December 2026 write the wall as `IfcWall` with a void for each opening that passes through it ([IFC site exchange](ifc-site-exchange.md)).

The reviewer opening the sheets and a named CAD/BIM receiver run on these packages are **pending**.

### H3 reviewer readback (pending: no reviewer has run it)

For an architectural or installer reviewer with the two stored BIM packages (takes A and B). The reviewer is given **only the IDs below**, not the expected values, and finds each item in the sheets and then in Studio. Fill one row per ID and package. Expected values are in `arch-sheets-takes.test.ts` and are compared afterwards, not shown to the reviewer.

| Field | Fill in |
| --- | --- |
| Reviewer role (architectural / installer), date | |
| Package ID and ZIP SHA-256, take number and scene revision (from the plan's subtitle) | |
| ID looked up (blind): `room-b`, `door-ab`, `wall-bc`, `stop-experience` | |
| Found on `bim/plan.pdf`? Where | |
| Found in `bim/opening-schedule.csv` / `experience/visitor-route.csv`? Row | |
| Observed dimension or order (width, height, bottom, X; stop number) | |
| Same item found in Studio at that take? | |
| Loss or mismatch noticed (name, dimension, position, order, missing opening semantics in IFC) | |
| Receiver and version, if a CAD/BIM file was opened (none approved and reachable for IFC on 11 December) | |

A row counts only when filled by a person. Generated-file checks stay as they are when this sheet is empty.

All of this is parser-level proof on synthetic fixtures. No installer, spreadsheet application or receiving app has opened these files.

## Using the files as they ship today

This is the convention the current files follow.

- **Units.** Every length is in metres, with Y up and X/Z the plan. Headers carry their unit: `(m)`, `(m2)`, `(s)`, `(deg)`, `(W)`. The package readiness report states the same units for each file:
  - `experience/visitor-route.csv`: metres, square metres and seconds;
  - `experience/graphics-schedule.csv`: metres and degrees;
  - `experience/power-av-schedule.csv`: metres and watts.

  The bytes are identical whether they come from the ZIP (`/api/exports/:id/archive`), from a single file link (`/api/exports/:id/files/<path>`) or from storage. Switching the scene's display units to feet and inches changes only the drawings: the CSVs stay in metres, as `experience-power-point.test.ts` checks.
- **`Y (m)` is the centre of the object's box, not its bottom.** Both schedules now end with `Bottom (m)` = `Y (m)` − height / 2, so the bottom is read directly. Top = `Y (m)` + `Height (m)` / 2 in the graphics schedule. The Power/AV schedule has no height column; its `Bottom (m)` comes from the drawn box, not a site measurement. Example: the graphic reads `Y 1.2`, `Height 2.4` and `Bottom 0`, so it stands on the floor and its top is at 2.4 m. Packages written before this change have no `Bottom (m)` column; for those, work it out from Y and Height as above.
- **An empty `Rated power (W)` with `Power evidence` `missing` means nobody has supplied a rating.** It does not mean 0 W, and it is not a measurement. Such a row adds no watts to the indicative load (it is counted as an unknown item instead), and `Unresolved questions` says what to supply. For a power point stored as `installation` + notes, the supply (amps, volts, phases) is only the free text in `Notes`. No column carries it, and nothing checks it against the load. Read it as an owner note, not a rated capacity.
- **A raw World export has no placement transform.** `previs/world/<id>.ply` is the scan exactly as captured: not rescaled, not rotated and not grounded. The scale, ground offset and yaw set in Studio are written to no file, and the engine manifest does not list the world at all. Since #317, the package readiness assumptions name each value that is not applied, for example "World Terrace scan is exported unplaced (previs/world/scan.ply): scale ×1.7, ground −0.42 m and yaw 30° are not applied". To line the scan up with `scene.usda`, re-apply those values by hand.

## 1. Schedule `Y (m)`: what the number meant before `Bottom (m)` (settled: option B)

This section records the comparison made before #298. Packages written since then end with `Bottom (m)`.

Frozen take `take 2 "Install pass", scene revision 3`. These are the exact rows, with columns trimmed:

```
graphics.csv  "e-graphic", …,"Arrival graphic","zone-0",…,Width 2,Height 2.4,Depth 0.05,…,X -7,Y 1.2,Z -3,…
power-av.csv  "e-screen",  …,"Projection surface","projection","zone-1",…,X -3,Y 1,  Z -3,"C-3/R-3",…
power-av.csv  "e-speaker", …,"Audio speaker","audio","zone-2",…,          X 5, Y 0.5,Z -3,"C5/R-3",…
power-av.csv  "e-stand",   …,"Display stand","installation","zone-2",…,   X 5, Y 0.5,Z -3,"C5/R-3",…
```

The graphic panel is 2.4 m tall and sits on the floor, and its `Y (m)` reads `1.2`. The screen is 2 m tall and its `Y (m)` reads `1`. The value is the **centre of the box**, but before #298 neither the header nor the notes said so. An installer reading `Y 1.2` could take it as the panel's bottom edge, 1.2 m above the floor. The panel would then be fixed 1.2 m too high, with its top at 3.6 m instead of 2.4 m.

| Option (#140 comment 7567158672, #149) | Minimum reversible path | Evidence after approval |
| --- | --- | --- |
| A. Rename the header to `Y centre (m)` in both CSVs | Change one header string each in `GRAPHICS_HEADER` and `POWER_AV_HEADER`. The values don't change. Revert by restoring the strings. | A header readback test. Frozen packages written before the change keep their old header, because packages already written are never rewritten. |
| **B. Add a `Bottom (m)` column (= Y − height/2) — chosen** | Append one column at the end of each header, so existing columns keep their positions. Revert by dropping the column. | Shipped: these rows now read `0` for the graphic, screen, speaker and stand (`experience-installer-rooms.test.ts`). |
| C. Keep it as is and document it | Add one line in `docs/handoff-packages.md`. | None in the files themselves. The ambiguity stays in the package. |

## 2. Power evidence that isn't available

Every device row reads `Rated power (W)` empty, with `Power evidence` set to `missing`, and asks the question again:

```
"e-stand",…,"installation","zone-2","Dwell",5,0.5,-3,"C5/R-3",0,0,"assumed","scene drawing; not a site measurement","","missing","","Not applicable",…,
  "Rated power (W) for Display stand is unknown: supply the manufacturer rating or an owner estimate",…
```

When the power point is stored as installation + notes (#293), the row is `floor-box-1`, `Kind installation`, `Rated power (W)` empty and `Power evidence missing`. The supply details survive only as free text in `Notes`: `"Power point FB-1: 16 A single-phase, 230 V; ""check RCD"" (synthetic)"`. No header names a supply, capacity, circuit or amps, and the point adds 0 W to the indicative load. Location is always `assumed` (scene drawing) and never `measured`.

Here is what the draft looks like next to the frozen take. In the draft only, I set e-screen to 450 W with a manufacturer basis. The draft then reads `450 / assumed`, while the frozen take and a re-export of that take stay byte-identical with `"" / missing`.

| Option (#47 comment 7562075115) | Minimum reversible path | Evidence after approval |
| --- | --- | --- |
| **(i) Keep installation + notes (current, documented) — chosen** | Nothing to change. | #293 is already on main. |
| (ii) A `power-point` kind with supply A / V / phases, kept out of the load | Needs an S08 #133 schema version step, a new kind in the allowlist, and new Power/AV header columns. Reversible only before a frozen pack uses the kind. | A schema migration test, the header readback, a check that load totals don't change, and a parser readback. |
| (iii) A capacity field on equipment | Same schema step and header change as (ii). | Same as (ii). |

## 3. World placement: fields that aren't exported

With placement set to scale 1.7, ground −0.42 m and yaw 30°, the previs package contains `previs/layout.usda`, `previs/plan.pdf`, `previs/scene.usda` and `previs/world/scan.ply`:

- **Plate row:** `writer world-splat`, `fidelity visual_only`, `units "as captured (not rescaled)"`, `state ready`.
- **Readiness:** reads ready. Its only assumption is "1 object is still blockout and will export as grey boxes". Before #317, nothing said the world was not placed; readiness now adds the line quoted in "Using the files as they ship today".
- **Engine package:** `scene.glb`, `collision.glb` and `manifest.json`. The manifest lists objects `["deck"]` only, because the world is excluded by `drawnObjects`.
- **No file** contains `metricScale`, `groundOffset`, `flipY`, `yaw`, `metric_scale` or `ground_plane`. A receiver that loads `scan.ply` next to `scene.usda` sees the raw capture: unscaled, not rotated, and not grounded.

| Option (#148 comment 7564127341) | Minimum reversible path | Evidence after approval |
| --- | --- | --- |
| A. A placement sidecar `previs/world/<id>.placement.json` | Add a file to the `world-splat` contributor. Existing files don't change. Revert by removing the file. | The sidecar values equal the scene's (1.7, −0.42, 30°, flipY). A parser readback. |
| B. A USD `Xform` that references the plate | Changes `scene.usda`. Needs a receiver round trip (Blender, #148), which the owner approves. | A usd-core readback of the transform, plus a dated receiver record. |
| **C. Say "not placed" in readiness — chosen** | Add one readiness assumption string. Revert by deleting it. | The readiness test shows the assumption whenever a world has a non-identity placement. |

What already existed for each option, on main `1d0bc38` before the decisions:

- **One source for the transform.** `worldFrame()` (`shared/world.ts`) turns the stored params into scale, ground offset, flipX (π when `flipY`) and yaw in radians. Any option can write that one result, so the exported values can't drift from what Studio shows.
- **A. Sidecar.** The previs pack has no JSON manifest to extend: it is USD layers, PDFs and the copied plate (`copies("world-splat", ["previs"])`). A sidecar would be the first JSON file in that pack. `engine/manifest.json` is the only JSON manifest, but it belongs to the engine pack, which never contains the plate. It also lists only `drawnObjects`, and those exclude `world`.
- **B. USD `Xform`.** `usda.ts` writes Xforms for drawn objects only. Referencing a `.ply` or `.spz` from USD needs a plugin on the receiver's side, so this option depends on a receiver record (#148, S06's owners). It is the least reversible of the three.
- **C. Readiness.** Per-file readiness units already read `as captured (not rescaled)` for `world-splat`. That covers scale, but not yaw, the upright flip or ground offset. Package assumptions are the existing place for a sentence such as "World <name> is exported unplaced: scale ×1.7, ground −0.42 m, yaw 30° not applied". This option is the smallest, needs no format change and works with every receiver.

## Convention examples and decisions

**Installation + notes convention for a power point (#47 option (i), shipped).**

- **Accepted.** Equipment of kind `installation` on the floor box, with no rating, `powerSource` `unknown`, and notes `Power point FB-1: 16 A single-phase, 230 V; "check RCD"`. The stored row reads location `assumed`, power `missing` and throw `not applicable`. The notes are verbatim and CSV-quoted, and the row adds 0 W to the indicative load. Test: `experience-power-point.test.ts` (#293).
- **Refused.** Typing the supply capacity as a rating (16 A × 230 V = 3680 W) with `powerSource` `unknown` is rejected with 422 "Known power needs an explicit source". A capacity can't turn into an unsourced load. Test: `experience-installer-rooms.test.ts`, the third test.
- **Still possible, and wrong.** The same 3680 W entered with source `manufacturer` or `owner-estimate` is accepted. It would then count as draw, which is why the convention keeps capacity in the notes.

**The smallest approval for a power point that machines can read (#47 (ii) or (iii)).** It takes two decisions:
1. The owner chooses (ii), a `power-point` kind, or (iii), a capacity field on equipment.
2. S08 agrees to a #133 saved-preset schema version step that adds that kind or field.

After that, the change is appended Power/AV columns for supply A, V and phases, with their own evidence, kept out of the load totals. The evidence after approval would be:
- a schema migration test (version 1 presets still load);
- a stored-row test where capacity has its own columns and evidence;
- a check that the load is unchanged;
- an `export-parsers` readback.

**Disclosure on the installer sheet (#140 comment 7562070948; owner chose (a)).** The choices:
- (a) ship nothing more than take number + Stop ID, as today;
- (b) add a comment count and open/resolved state per Stop ID;
- (c) add comment bodies and author names.

A Take ID column is optional with any of them. The evidence after approval comes from extending `installer-review-trace.test.ts`:
- (a): the stored route sheet still has no review content, before and after revoking the link.
- (b): the counts per Stop ID equal the owner's review view, and no body or author appears.
- (c): bodies appear exactly as written, and the packages already downloaded are listed as keeping them after revocation.

**Does documenting Y alone satisfy the convention?** For the graphics schedule, yes. It carries `Height (m)`, so bottom = Y − Height/2 can be worked out from the file alone, and the test checks it against the fixture's own dimensions (bottom 0 m).

For the Power/AV schedule, no. It has `Y (m)` and no height, so the bottom of a device couldn't be derived from that file. The owner chose option B, so both schedules now carry `Bottom (m)` as their last column; `experience-installer-rooms.test.ts` reads `0` for the graphic, screen, speaker and stand, and checks the graphic's value against the fixture's own dimensions.

## Other owner gates, unchanged

- Storage preflight on direct ZIP URLs: this would reverse #260, so it is not done.
- Package history or a reopen UI: not done.
- S06 Blender/MVR (#295, #297) and Session 10 IFC/STEP are separate and not touched.
