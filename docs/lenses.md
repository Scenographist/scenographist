# Discipline lenses (#15, #16, #17, #18)

Each lens adds object kinds and a scene setting to the scene document, a few
pure maths modules under `shared/lens/`, and Studio panels under
`client/src/components/lens/`. Nothing in a lens bypasses the scene's single
write path: every lens edit is an ordinary scene operation sent to the
SceneGraph Durable Object, validated by `validateScene` and logged like any
other operation, with undo and history.

## How a lens plugs in

- **Kinds and settings.** `shared/lens/*/schema.ts` calls `registerKind` and
  `registerSceneSetting`. `shared/registrations.ts` imports all four, and is
  imported first by `worker/index.ts` and `client/src/main.tsx`, so the Worker
  and the browser validate against the same registry.
- **Scene rules.** `registerSceneRule(name, rule)` adds a check that runs at
  the end of `validateScene`. Lenses use it for cross-references that a schema
  alone cannot check (a shot's camera exists; a fixture's bar exists). A
  violation has the code `invalid-reference` and returns 422.
- **Assets in settings.** `registerSettingAssets(key, fn)` names the R2 keys a
  setting holds (shot thumbnails, LOD models). The SceneGraph refuses with 400
  any such key outside `users/<owner>/` or containing `..`, so one user cannot
  point a scene at another user's files.
- **Studio.** `client/src/components/lens/index.ts` registers the object
  shapes, mode panels (`registerModePanel`) and Inspector sections
  (`registerInspectorSection`). Panels talk to the viewport only through
  `viewport-bridge.ts`: a camera view with a frame and guides, overlay objects,
  a translation snap, a sun light, a frame capture and per-object mesh stats.
  Panels clear what they set when they unmount.

Generated objects carry the `visual only` provenance tag. Any lens result that
measures a generated object (sightlines, clearances, colliders, schedules)
measures its box, and says so.

Loudspeakers, projectors, projection surfaces and flat LED screens belong to no
lens. See [equipment.md](equipment.md).

## Film lens (#15): Shoot mode

Kinds: `camera` (sensor format and gate in mm, focal length, focus distance,
aperture, aspect `2.39:1`, `1.85:1`, `16:9` or `4:3`) and `led_wall` (radius,
height and arc of a vertical cylinder section). Setting: `lens-film`, the
ordered shot list.

- Field of view is `2·atan(gate / 2f)` on the gate cropped to the aspect ratio.
- "Look through camera" puts the viewport at the camera with its vertical
  field of view, letterboxed to the aspect ratio, with centre guides and
  safe areas at 93% (action) and 90% (title).
- The plan view draws each camera's frustum to its focus distance (capped at
  30 m). Shots are reordered by drag and drop; numbers follow the order.
- "Capture frame" renders the shot's camera view, uploads the PNG and stores
  its key on the shot. "Draw dolly" takes two clicks on the plan, start then
  end, at the camera's height and rotation, and stores both poses with a
  sampled path, drawn on the plan. "Preview start", "Preview end" and the
  slider look through the camera along the move.
- "Try an orbit" turns the shot's camera around a chosen object and previews it
  on the plan and through the camera. Nothing is written until **Save to shot**,
  which stores an ordinary dolly that older builds read, and changes only that
  shot's path. **Undo orbit** puts the previous path back while the shot still holds
  the orbit; Studio's own Undo covers objects, not shots. The preview lists the loop seam, how much of the path keeps each
  continuity mark's centre in frame, the timed and manual cues inside the shot's
  frame range, and what is not covered. The pivot itself is kept only in the
  downloaded record. Rolled cameras are refused, easing and hidden marks are not
  checked, and USD, model and plan exports still carry the camera's set position.
- **Review shots** (`Shift+Y`) opens two shots with one large outline framing. Moving a mark shows which
  eyeline, focus distance and wall edge changes, in words as well as colour. Nothing is
  written until **Save move**; **Undo move** puts it back. An unsaved move survives closing the review and
  a reload of the tab. A move that the scene refuses stays in hand, with the reason. It changes X and Z only, never the height.
  While the review is open, Studio's keys and command list do nothing.
  - *In view first:* the framing, the two shots, Plan, the mark with its four direction buttons, Save and Discard, the
    readings, and the strip of all shots, which can be closed.
  - *Behind "Lens and exact position":* lens, gate, field of view, focus distance, the camera's USD name, X and Z as numbers, the
    size of a step, the captured frame and the limits.
  - *Without a pointer:* the direction buttons, or the arrow keys on the mark in the plan (Shift for 0.5 m). By touch: the same
    buttons, or a drag in the plan.
  - Cameras that share a name are told apart by their USD names. A shot whose wall coverage is not known says "Unresolved".
  - Eyelines run between the centres of the marks. Whether something hides a mark is not checked, and a dolly shot is read from its
    camera's set position.
- The camera Inspector sets height, pan, tilt and roll as ordinary move and
  rotate operations.
- **LED wall check.** Rays through the frame are intersected with the wall's
  inner surface. The panel reports the share of the frame that lands on the
  wall, the share of the wall in view, and warns when the frame leaves the
  wall. Set pieces in front of the wall are not treated as occluding it.
- Wall convention: the arc is centred on the wall object's local −Z and faces
  its centre of curvature, which is `position + rotY(0, −h/2, −(zMin+zMax)/2)`.
  The wall is checked against the scene bounds but **not** for overlap: its box
  encloses the stage it wraps, so pieces standing inside the volume would
  otherwise be refused.
- A camera is checked for neither overlap nor bounds: a long lens can stand
  outside the stage.

Exports: shot list PDF (with thumbnails), camera plan PDF at 1:100, and a
cameras USD file (`.usda`, `metersPerUnit = 0.01`, so focal length and
aperture read in mm, and the scene id and provenance in `customLayerData`).

## Stage lens (#16): Light mode

Kinds: `seating_block` (rows, seats per row, spacing, rake, eye height, first
row letter and seat number), `lighting_position` (bar or truss), `fixture`
(type, mode, channel, universe, address, colour, purpose, the bar it hangs
on, offset along the bar, focus point and beam angle) and `masking` (border or
leg). Setting: `lens-stage`, the acting area polygon and target height. The
default acting area is the stage bounds inset by 0.5 m.

**The playing area (#849).** A stage scene's size is its playing area: the box
that scenery, props, people and masking must fit in. It is not the venue.
Audience seating, lighting positions and fixtures may sit outside it.
`shared/lens/stage/envelope.ts` holds that rule; the inspector, light plot,
sightlines and Stage pack notes all read it and give the distance past each
side in the scene's units. **Add bar** hangs the bar at 6 m, or just under the
top of a lower playing area. Seating is added in front of the stage and named
as outside. None of this checks a real venue's size, structure or approval.

- **Light plot.** Add bars, then drag a fixture type from the tray onto a bar
  (or click to hang it on the selected bar). New fixtures take the next
  channel and the next free DMX address. Beam pools are drawn on the plan and,
  for selected fixtures, as cones in the viewport. The patch table lists
  channel, fixture, type, position, `universe.address`, colour and purpose;
  channel, address, colour and purpose are edited in place. With a generated
  world in the scene, the panel notes that the world's lighting is baked in
  and the plot's fixtures do not relight it.
- **Sightlines.** Every seat's eye casts a ray to targets sampled on the acting
  area at 1 m spacing and the target height. The work runs in a Web Worker
  and recomputes when the scene changes. The plan shows a heat map per seat;
  clicking a seat shows its view from the eye height (labelled with row, seat
  and eye height) and outlines the seats a selected piece blocks. A legend
  reads the heat map's colours. The summary
  reads "N% of seats see the full acting area" and names the set piece hidden
  from the most seats. Seating, bars, fixtures and cameras do not occlude. An
  object that contains a target (the platform a performer stands on) is
  skipped for that target.
- Pool diameter is `2 · throw · tan(beam / 2)`.

Exports: ground plan PDF at 1:50 with centre line (CL) and setting line (SL),
centre-line section PDF at 1:50, and MVR 1.6. Source world-space positions and
ZYX mounting rotations are converted to right-handed Z-up/mm. Nested grouping
uses parent-relative matrices without reapplying source parent transforms.
Stable UUIDs support repeat exports; FixtureID/Numeric and UnitNumber use the
channel. Generic GDTF profiles are separated by type/beam angle and labelled
visual only; source provenance is retained separately. Invalid patches fail
before export jobs are queued.

Beam aim reuses the focus-basis helpers from #55 through an MVR Beam
Alignment, expressed in the full mounting frame. Mounting matrices retain the
stored pitch, yaw and roll; the beam direction and FocusPoint retain the focus.
Moving-head pan/tilt in root UserData is a yaw-only diagnostic, not DMX or a
replacement for a manufacturer profile.

The [S08 validation record](s08-mvr-validation.md) documents the five-rig corpus,
independent pymvr/pygdtf checks in CI and the real local package/direct-download
regression. No actual Vectorworks, grandMA3, Capture, Depence or Lightwright
import was available. These application acceptance checks remain open; valid
archives/readers alone do not establish product compatibility.

General export parser checks also run in `export-parsers` (see `docs/handoff-packages.md`).

## Games lens (#17): Blockout mode

Setting: `lens-games`, holding player metrics, platform target, kit grid and
snap, and LOD keys per object.

- **Player metrics** (popover): capsule height 1.8 m and radius 0.35 m, step
  0.45 m, jump 1.2 m high and 3.5 m far, door 1.0 × 2.1 m, eye height 1.65 m.
  Violations are outlined in coral in the viewport and listed in the panel:
  narrow and low doors, gaps too wide to jump, steps higher than the jump,
  and a raised surface with no neighbour, ramp, stair or lower stepping
  surface within a jump.
- **Overlays,** one at a time: walkable surfaces, slope angle over the
  limit, collision boxes (generated objects in violet, as visual only; a door opens the wall it belongs to), line
  of sight and cover height (low when the top reaches half the capsule, high
  at full capsule height). Metric issues are always outlined in coral; a
  doorway that fails is labelled with its measured width and height.
- **Line of sight:** click two points on the plan. Each eye stands at eye
  height above the walkable surface under it; the result reads "Clear" or
  "Blocked by" the objects in the way, which are outlined.
- **Start point (#1228):** the scene setting `play-start` holds the feet in metres
  and the way faced. Every walk begins there, and a take freezes it. Without
  one a walk begins at the visitor route or the front edge, and the panel says so.
- **Reach (#1228):** `shared/lens/games/navigation.ts` samples the floor every
  0.2 m (coarser above 1,200 m²) and tries each step with the walk itself; a
  game's player also jumps. It names rooms and loose objects with no way found, and
  those with no way back. "No way found" is not proof: a gap between loose
  objects can lie between the samples. Rooms have no height, so standing on a deck
  over a room counts as being in it. The panel says both. It uses generated models' boxes, runs in the browser and is
  not stored. Doors are sampled along their middle. Not an access or escape check.
- **Walk mode:** WASD to move, Q/E or arrows to turn, drag the 3D view or Page
  Up and Page Down to look, Shift to run, J or Space to jump, F to select what
  is ahead within 2.5 m, Esc to stop. Guided walk uses the same controller
  (`shared/lens/games/play.ts`, `walk-controller.ts`). Space presses a button
  that has the focus, so J always jumps. The capsule steps up anything no higher
  than the step height and is stopped by anything taller. At run speed a jump
  clears a gap, edge to edge, up to the jump distance, and rises to the jump
  height; gravity follows from those two and the run speed. Stairs are walked
  step by step here, while the exported collider is still one box. A minimap shows the path; its length and time
  at run speed are reported.
- **Budget strip:** triangles, materials, texture memory and draw calls for
  the target platform. Measured in the browser from loaded geometry.
- **Per-object budget:** every object with an asset, over budget first. The
  full current source file is measured with instance multiplicity, independently
  of placeholders or hidden part roots. This fresh measurement wins over a
  stored count from a succeeded job with the same asset key; otherwise the row
  says "not yet measured". Studio corrects older stored counts when needed.
  Each object's share is the platform's budget split evenly across these objects.
- **LODs:** static attribute-aware Meshopt simplification targets half, a
  quarter and an eighth of source triangles within a fixed approximate error
  bound. Targets may be missed or levels identical. Each exported GLB is decoded
  with Studio's configured Draco/Meshopt/KTX2 pipeline and measured before saving.
  Actual file/geometry bytes and processing times are shown; smaller topology
  can mean larger files. Unsupported features, including KTX2 texture export,
  are explicitly refused. Source geometry and provenance remain unchanged.
  The slider previews uploaded levels using the original source scale, with
  measured counts beside targets. Saved LODs are bound to the exact source asset;
  legacy/unbound or replaced-source sets require remaking before preview/export.
  Cancellation, scene/revision changes and resource disposal are covered by
  [the LOD validation record](s08-lod-geometry.md).
- **Kit:** objects sharing an asset, or the same kind and size to the
  centimetre, are grouped with counts. With kit snap on, the move gizmo snaps
  to the grid; "Snap selected" snaps positions in X and Z.

## Architecture and interiors lens (#18)

Setting: `lens-arch`, holding units (metric or imperial), minimum route width,
free space per furniture role and the stored sun setting.

- **Blockout: dimensioned plan.** Walls, openings with door swings, rooms with
  their areas, and a dimension string per wall. Lengths switch between metres
  and feet and inches to the nearest 1/8 inch; areas stay in m² and add ft²
  in imperial. Rooms are #7 volumes, or any object whose role starts with
  "room". The switch applies to the whole scene: every length Studio shows
  follows it. That covers the header, Inspector readouts, viewport dimensions,
  scale bar and measurements, the Dress, Takes and From image panels, and the
  stage, film and games lenses. It comes from one store in
  `client/src/lib/units.ts`, set from `lens-arch` by the studio page. Number
  fields still take metres, which is the stored unit.
- **Clearances.** Each furniture object needs free space on its front (its
  local +Z side). An object in that space is a conflict. Each straight route
  between two doors is sampled for its narrowest width, and a route narrower
  than the minimum reads "route narrows to X m, minimum Y m". Conflicts are
  outlined in coral on the plan and in the viewport.
- **Windows** are drawn with two glazing lines; doors with their swing.
- **Areas:** clicking a row of the area table selects the room.
- **Section cut:** drag a line on the plan (or click two points) to see the
  section, with levels and ceiling heights. Drag either end, A or A', to move
  the cut.
- **Light: daylight.** Choose a bundled city, a date and a time. The sun's
  position uses NOAA's general solar position equations, which NOAA states are
  accurate to about one degree. North comes from #7's
  `settings.blockout.northAngle` (0 until it exists). The viewport lights the
  scene from the sun, with shadows and the day's sun path. Saving stores the
  setting, which also moves the scene to the Lit stage on the dashboard. The
  panel reads "Preview, not a compliance calculation".
- **Dress: schedule.** Furniture is grouped by asset, or by name and size to
  the centimetre. The schedule exports as CSV. "Replace from catalogue" swaps
  every object in the selected schedule rows for a generic catalogue item at
  its nominal size: rename, resize keeping its base on the floor, finish and a
  note. A row is the line item, so one swap never splits it. Locked objects
  are skipped. The finishes board
  groups objects by material, each with a colour swatch: a material written
  as a hex colour shows that colour, common finish words (oak, walnut, steel,
  stone, fabric and so on) a fixed colour, anything else a muted colour
  derived from its name.

## Open questions and the answers this build uses

These are working answers, stated in code comments and here. Each can change
without a data migration.

| Issue | Question | Answer used |
| --- | --- | --- |
| #15 | Sensor dimensions | Five formats bundled in `shared/lens/film/optics.ts`: full frame 36 × 24, Super 35 4-perf 24.89 × 18.66, ALEXA Mini LF open gate 36.70 × 25.54, ALEXA 35 open gate 27.99 × 19.22, Micro Four Thirds 17.3 × 13.0 mm. All five agree with secondary sources, and the two ARRI gates agree with photosite count × pitch (4448 × 3096 at 8.25 µm; 4608 × 3164 at 6.075 µm). ARRI's own pages could not be fetched from the build environment; confirm them there before release. Any sensor can be entered by hand. |
| #15 | Safe areas | 93% action, 90% title. |
| #15 | LED occlusion | Not modelled; the panel says so. |
| #16 | Seat that sees "the full acting area" | Every 1 m sample target visible from the eye. |
| #16 | GDTF profiles | Generic first-party profiles: dimmer only, or dimmer, pan and tilt for a moving head. `GDTFSpec` names include the `.gdtf` extension. |
| #16 | Sheet sizes | ISO A sheets up to A0; a larger drawing gets a custom sheet rather than tiling. |
| #17 | Cover thresholds | Half capsule height for low cover, full capsule height for high. |
| #17 | Run speed, slope limit | 6 m/s and 45°. |
| #17 | Per-object budget | The platform triangle budget split evenly across objects with an asset. |
| #17 | Platform budgets | Mobile 300k triangles, 50 materials, 256 MB textures, 150 draw calls; console 5M, 400, 2 GB, 2,000; PC 10M, 800, 4 GB, 4,000. These are working defaults, not platform-holder or engine limits. |
| #18 | Catalogue | A static first-party list in `shared/lens/arch/schedule.ts`; no third-party data. |
| #18 | Geocoding | None. Cities are bundled with fixed UTC offsets; daylight saving is not applied. |
| #18 | Front of furniture | The object's local +Z side. |
| #18 | Route width and free space | 0.90 m route; free space per role: chair 0.6, table 0.75, sofa 0.45, bed 0.6, desk 0.9, cabinet 0.9, otherwise 0.45 m. |
| #18 | Door or window | #7's `opening` has no flag. A name or role saying "door" or "window" wins; otherwise a sill (`position.y − height/2`) above 0.3 m is a window. `hinge` and `swing` params are honoured if present; otherwise the door hinges at its start and swings into local +Z. |

## Seams with other issues

- **#7 (blockout kinds).** Lenses read `platform`, `stair`, `ramp`, `wall`,
  `opening`, `volume`, `column` and `figure` by kind name, and
  `settings.blockout` (`northAngle`, `centreLine`, `settingLine`). Until #7
  lands these are absent, and the lenses fall back to roles and zeros.
- **#9 (per-object generation).** LODs and the budget read the object's
  `asset`. The games lens never writes the object's own asset.
- **#20 (handoff packages).** `scheduleRows`, `colliders`, `camerasUsda` and
  `rigMvr` are plain functions for the packager to call.

## Export libraries

PDF drawings use **pdf-lib** (pure JavaScript, no DOM, no native code), the
only PDF library in the bundle. `worker/test/lens-film.test.ts` and
`worker/test/lens-stage.test.ts` generate plan and section PDFs inside the
Workers test pool, which shows they run in the Worker runtime as well as the
browser. ZIP archives (MVR, GDTF) use **fflate**. Every drawing carries a
provenance mark in its title block and PDF metadata, stating whether any
visual-only object is drawn.

## Lens design pass (2026-12-08)

The Film, Stage, Games and Interior lens pages were compared with the shipped
panels and only the missing states were added. Deliberate differences kept:

- Games engine export and its failure/retry live in the Handoff dialog, not a
  Games tab. Overlay number keys are not bound: 1–4 are the Studio modes.
- Film Shoot keys are `[` `]` (prime lenses), `Shift+A` (aspect) and `←` `→`
  (cameras), registered through `lib/shortcuts` while the panel is open. The
  design's `C` and `W` keys are not bound because the Studio already uses them,
  and aspect is on `Shift+A` because a focused Take's approve key is `A`.
  Shots reorder with Alt+↑/↓ or the row's arrow buttons.
- Walk mode's `R` drops a route waypoint inside the existing walk-mode key
  capture, because the Studio's `R` tool key is global. Walk speed is half the
  run speed, as walk mode moves; the design's speeds were sample values.
- Stage seat view uses the main viewport, not an inset image. MVR always
  writes generic GDTF profiles, so a "missing profile" block does not apply;
  MVR is blocked only by no fixtures or patch problems, with the reason shown.
- Interior daylight keeps the city list and date picker. Traced rooms are
  rectangular volumes; non-rectangular loops and T-junction walls are reported
  as left out rather than guessed.
- Export progress percentages in the pages were simulated; the panels show a
  writing status and an inline failure with Retry instead.

Every new figure (wing visibility, seat distance, LED coverage, walkable area,
observer visibility, route blockers) is a geometric estimate from object boxes,
labelled as such, and not a calibration, sightline, safety or accessibility
certification.
