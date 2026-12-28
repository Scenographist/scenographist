# Saved Experience and Exhibition presets (#133)

The [owner decision on #47](https://github.com/Scenographist/scenographist/issues/47#issuecomment-7532272081)
selects optional presets over the existing graph. The discipline enum remains
stage, film, game, architecture and interior. Existing scenes are never inferred,
reassigned or activated from their title. This change needs no D1 migration.

## Saved contract for S08 / #140

`scene.settings['lens-experience']` is absent on old scenes, or `null` when disabled.
An enabled setting is `ExperiencePlan` version 1 in metres. Profile is
`experiential` (Experience) or `exhibition-event` (Exhibition). The existing portable
schema gains optional fields without defaults, so old portable fixtures keep the
same serialized shape. The registered **saved** schema additionally requires:

- `venue`: a simple 3–64 vertex X/Z polygon within scene bounds.
- Each route's `waypointIds`: one stable key for each `points` entry.
- `segmentIds`: one stable key for each consecutive pair of points.
- `zoneIds`: explicit ordered references to zones. Repeated visits are allowed.
- `stopIds`: one stable visit key per zoneIds entry. A repeated zone visit has
  its own identity, independent of route geometry and its changing display index.

Entity, waypoint, segment and stop keys are unique across the plan. References must
exist. IDs are opaque and preserve Unicode/whitespace; names are not identity.
All coordinates are finite metres in the scene's centred X/Z frame, Y up. Existing
portable limits (100 zones, 50 routes, 200 points per route and 1 MB scene size)
remain. Scene bounds constrain stored geometry; venue crossings are **warnings**,
so an offending route can be saved, reopened and corrected.

`shared/lens/experience/saved.ts` exports the concrete `SavedExperiencePlan` type
(venue and all route ID arrays required), `EXPERIENCE_KEY`, `savedExperienceSchema`,
`experienceOf(scene)`, `newExperience(scene, profile)`, `experienceOp(plan|null)`,
`validateSavedExperience`, `reorderExperienceStops` and `routeVenueViolations`. The latter returns
`{routeId, segmentId, segmentIndex}` and uses shared `segmentZones` interval
geometry, including concave boundaries whose endpoints alone would pass.

Every save uses the existing `set scene setting` operation, base revision,
authorization, D1/scene Durable Object transaction, operation log and broadcast.
Takes freeze and restore this same setting. Missing object/zone references or
malformed IDs are refused atomically. External consumers must repair references
in the same operation batch when removing a referenced object/zone.

## Authoring and history

In Studio Blockout, expand **Experience / Exhibition planning** to preview a
starting intent. **Experience** prepares a visitor plan. **Exhibition** and
**Event** share the exhibition plan for venue set-out. The Stage, Game, Film
and Architecture examples illustrate those disciplines’ tools. Choose
**Apply preset** to confirm a planning change, or **Cancel preview** to return to
the current view. A change to an existing preset updates its profile through
an ordinary scene operation, keeping saved geometry, routes, stops, display
units, cues and prior takes. The picker and the remove action both live inside
the existing disclosure. Start blank is available from New Scene with the
default settings.

The preset menu, preview and confirmation controls live inside the planning
disclosure. Tab reaches the menu, Apply and Cancel, and arrow keys preview a
choice. The command palette entry **Studio: preview a planning preset** opens
the disclosure and focuses the menu. The phone layout uses the same controls
with room for touch. [1440 × 900 desktop preview](evidence/studio-preset-preview/desktop.png) ·
[390 × 844 phone preview](evidence/studio-preset-preview/phone.png)

After applying, choose Draw zone, route or venue. Click the existing Plan viewport or use
labelled X/Z inputs, then Finish. Drafts are local until Finish; Cancel/Escape
discards them. Primitive shortcuts cancel a planning draft rather than activating
two tools. Saved zone/route redraws preserve their entity keys; route redraws retain
existing waypoint/segment slots and create keys only for added slots. Ordered
zone references are independent of polygon edits and point geometry. Stop IDs and their paired
zone IDs move together; appending a revisit creates a new stop ID. The pure
`reorderExperienceStops(plan, routeId, orderedStopIds)` helper requires a complete
permutation, preserves each stop/zone pair and leaves source data and geometry
unchanged. New routes
start with the displayed zone order, which can be reordered or appended to.

Undo/redo stores up to 20 accepted **planning** edits in this mounted editing
session. It sends inverse/forward settings through ordinary revision-checked
operations. Any intervening external edit/take disables stale history. Failed
requests retain the draft for retry and do not create history. A late HTTP result
cannot replace a newer socket revision. Reload restores saved geometry and IDs,
not the transient undo stack. Switching scenes or modes discards unsaved drafts.
If another editor changes or removes the target during a redraw, Finish retains
the draft and asks for a redraw against the current scene; it cannot silently
recreate a deleted route or overwrite that editor's geometry.

The scrollable planning panel keeps the existing viewport visible. Shared viewport
bridge overlays render polygons/routes and dispose with the existing overlay
lifecycle. No second scene renderer, graph, provider or paid operation is added.
Width is an explicit design target; speed stays unknown. Plan-box and venue checks
are geometry, not pedestrian prediction, accessibility/fire compliance, crowd
capacity, electrical or structural approval.

## Exports and remaining packs

Only enabled preset scenes add `experience/plan.json` to existing package kinds.
It contains the exact saved plan, including ordered zone/stop/waypoint/segment keys.
The portable handoff's layout JSON also retains those fields. An absent preset
adds neither a file nor a target to existing package manifests.

The owner-approved professional packs from **#47 / #140** now ship
in every package kind (previs, stage, engine, BIM) when a preset is saved. The
writer is `experience-packs` (`shared/lens/experience/packs.ts`):

| File | Content | Ordering and units |
|---|---|---|
| `experience/stand-drawing.pdf` | Dimensioned plan of the stand footprint against the venue grid (venue outline, labelled C/R grid lines from the saved origin and spacing, zone outlines, object footprints, stand width and depth, set-out from the nearest grid node), plus a front elevation looking north with overall height. | The title block states the units (metres, or feet and inches when the scene's display units are imperial) and the source: `take N "name", scene revision R`, `deleted take, scene revision R`, or `live scene, revision R`. The PDF Subject carries the usual provenance mark. |
| `experience/graphics-schedule.csv` | One row per `equipment` entry of kind `graphics`: surface and object ids, zone, width/height/depth (bounding size, not print bleed), material, position, yaw, grid reference and offset, provenance, notes, source, then `Bottom (m)`. `Y (m)` is the centre of the box; `Bottom (m)` = Y − Height/2 and is the last column, so earlier columns keep their positions. | Saved equipment order. Metres. |
| `experience/visitor-route.csv` | One row per stop, numbered from 1: route, stop id, zone id, zone name and kind, revisit flag, dwell intent, zone area, route length, target width, centreline clearance and centred corridor width. | The saved `stopIds`/`zoneIds` order of each route. Metres and seconds. |

Both CSVs quote every cell, use CRLF line endings and parse with a standard
reader. Text that starts with `=`, `+`, `-` or `@` is prefixed with an apostrophe
so spreadsheets do not run it. That includes a saved id; every other id is
written exactly.

What the packs do not claim:

- **Dwell intent** is the first `sequence` duration the owner saved for the zone,
  labelled "owner assumption". Where none is saved it is blank with basis
  "unknown", never zero.
- **Clearances** are plan-box geometry from `analyzeExperience`. They are not a
  crowd, egress, accessibility or fire assessment.
- **Grid** set-out assumes the saved grid has no rotation, as the #133 contract
  defines it.

### Power/AV schedule

`experience/power-av-schedule.csv` (writer `experience-power-av`,
`shared/lens/experience/power-av.ts`) has one row per relevant saved device, in
saved equipment order. Relevant means every equipment entry that is not a graphic
surface, plus any graphic surface with a saved power rating or source (a lit
graphic). Units are in every header: metres, watts and degrees.
`Y (m)` is the centre of the drawn box. The last column, `Bottom (m)`, is
Y − height/2 of the same box; it is scene geometry like the rest of the location
group, never a site measurement.

Each column group states its own evidence, and none is ever promoted:

| Column group | Source | Evidence |
|---|---|---|
| Location (X/Y/Z, grid reference and offset) | Scene object | Always `assumed`. The basis says "scene drawing" or "generated geometry" (visual only, asset or part). |
| Rated power (W) | #133 equipment rating | `assumed` for a manufacturer rating or owner estimate (a nameplate, not a measured draw); `missing` when none is saved. No diversity or circuit sizing. |
| Throw/range | #135 evidence via `inspectAv` (#179) for the device bound to a saved AV set-up | `measured` only when every input is measured; `assumed` otherwise; `missing` when an input is missing or no set-up binds the device. Projectors give throw distance (shortest/longest) and whether the lens is within range; LED screens give viewer distance. Audio coverage is not modelled and is `missing`. Other kinds are `not applicable`. |

Before computing, the schedule downgrades (never raises) any measured screen,
lens or viewer geometry whose bound object has moved, is generated, or no longer
exists. A lens that is no longer in the scene loses its throw-ratio evidence.
Every missing or downgraded value adds a question to "Unresolved questions".

**Saved AV set-ups.** The package writer reads `lens-av` and the optional
`lens-av-comparison` (#135) from the captured scene. It matches each projector
or LED screen to its saved binding. If both set-ups bind the same device, the
schedule leaves its range blank and asks which one applies. The resolver
re-derives screen, lens and viewer geometry from the bound objects:

- an unbound or deleted object is `missing`;
- generated ancestry is `assumed (generated)`;
- a measured value whose geometry has since changed is `assumed (drawing)`;
- a deleted lens loses its throw-ratio evidence.

The schedule turns each downgrade into a question ("re-measure on site",
"measure the real device"). Its own downgrade-only guard stays as a second
check. A scene with no saved set-up keeps every projector and LED-screen
throw/range `missing`, each with a question asking to bind the device.

No discipline or professional-application compatibility is invented.

## Compatibility evidence and rollback

`tests/fixtures/experience/stage-compatibility.json` was generated from a detached
unchanged main checkout `dcd087ef4e380bd20017e3cbf2245442db17433e`, using the existing
`scripts/export-fixtures.ts` stage scene. It records the opened scene plus SHA-256
for ground plan/section PDFs, layout DXF, rig MVR and materials JSON. The Worker
regression opens that scene and matches every byte hash. Both runtimes use UTC and
the same declared time to control existing ZIP date fields; clocks/UUIDs are not
changed in production. Regenerate only against the intended baseline checkout:

```sh
TZ=UTC node --import tsx scripts/experience-stage-golden.mjs <baseline-checkout> <output.json>
```

`worker/test/experience-presets.test.ts` checks storage, reference guards, geometry,
revision conflicts, ownership, takes and exact export keys. Client tests exercise
accepted/failed/stale undo, route/zone edits and late HTTP responses. The Chromium
case draws two zones and an actual canvas-picked route, reopens it, edits a zone,
undo/redoes, reorders the journey, restores a take and downloads its queued export.
The authored U-shaped venue has an `across-notch` segment with both endpoints
inside but part of the segment outside. These are synthetic test inputs, not
surveyed venue or provider evidence.

No rows are migrated or rewritten on release. Existing no-preset scenes remain
compatible with the previous build. A previous build can read the opaque setting
but its strict registry cannot edit or restore enabled preset scenes: retain this
additive registration in a rollback build if those scenes must remain editable.
Do not silently strip saved planning data or rewrite historical takes to downgrade.
All production changes and rollback decisions remain owner-controlled.
