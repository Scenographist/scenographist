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

In Studio Blockout, expand **Experience / Exhibition planning**, opt into a
preset, then Draw zone, route or venue. Click the existing Plan viewport or use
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

The four owner-approved professional packs remain tracked by **#47 / #140**:
stand drawing PDF, graphics CSV, power/AV schedule and visitor route sheet. This
PR supplies their saved input contract, not a claim that all four packs ship.
AV evidence integration is separately tracked in #135. No field defaults to
measured, and no discipline or professional-application compatibility is invented.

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
