# Experiential and exhibition/event workflows (#47)

## Proposed product decision — owner approval pending

Recommend **optional presets with shared planning capabilities**, rather than
immediately adding discipline values. Experiential design emphasizes a sequenced
visitor journey, interactions and audiovisual zones; exhibition/event planning
emphasizes stands, exhibitors, venue grids, graphics and equipment handoff. They
share geometry and equipment, but deserve different defaults and navigation.
They should not be conflated with stage rigging or certified crowd simulation.

| Concern | New disciplines | Optional presets (recommended first) |
| --- | --- | --- |
| Document/API | Expand discipline enum and every exhaustive consumer; define migration/backward compatibility | Preserve five values; optional versioned plan setting after approval |
| Existing scenes | Need reassignment policy; no inference from titles | Opt-in existing scene, keep discipline and objects |
| Navigation/creation | New top-level discipline choices and bespoke default lens | Named preset choice plus planning panel using existing renderer/registry |
| Exports | New default-pack mapping and connector/client updates | Add schedule contributors when a plan exists; existing packs stay compatible |
| Future extension | Clear identity but more enums/migrations and overlapping lens code | Capability modules remain reusable if dedicated disciplines are later approved |

No scene setting or new discipline is registered by this foundation. The portable
version-1 data can be saved as a future `lens-experience` setting or adopted by new
disciplines after that decision. No D1 migration or existing-scene rewrite is
needed for these pure modules. UI/persistence integration awaits the owner choice
recorded in #47; this is not a claim that dedicated workflows have shipped.

The additive [computational geometry modules](experience-geometry.md) extend this
foundation with route topology, concave venue containment/union utilization and
explicit-input flat AV calculations. They preserve these schemas and handoffs;
the same owner architecture decision remains pending.

## Implemented reusable modules

`shared/lens/experience/` operates on validated existing scene objects. It does
not create a second graph, renderer, object registry or design system.

- Strict metre schemas for experience/exhibitor/booth/dwell/interaction/sound
  polygons, points of interest, routes, venue grids and zone sequences. Named
  object references preserve stable IDs; deleted/missing references fail.
- Scene X/Z are centred on the footprint, Y is up, matching `shared/scene.ts`.
  Self-crossing/degenerate polygons, non-finite values, out-of-bounds plans,
  duplicate IDs and double-counted equipment fail validation.
- Polygon areas, exact plan footprint separation, full-segment route distances
  and centreline clearance (not vertex sampling), zone touch/overlap relations,
  misplaced interaction points, grid offset and screen viewing distance/angle.
  Screen normal is local +Z and degrees use the shared scene rotation helper.
- Rotated footprint boxes; tilted objects use conservative world-AABB
  projections. These are plan-box checks, not reconstructed mesh surfaces.
  Hidden objects and world/light/camera/people groups are excluded from static
  obstacles. Vertical passage clearance, overpasses, obstacle holes and routes
  around obstacles are not modeled; a projected conflict is a review flag.
- Source-labelled rated power and unknown counts. Manufacturer values and owner
  estimates remain distinct. Unknown power is null, never silently zero; the
  known subtotal is not the complete demand. No diversity, circuit sizing,
  protective devices, electrical design or safety approval is calculated.
- Explicit assumed walking speed, dwell and sequence durations. Unknown remains
  null; no crowd capacity, behavior prediction or occupancy certification.

Analysis has a conservative two-million-comparison work budget and returns at
most 1,000 conflict details with full count/truncation flags. It rejects more
complex input with a clear budget error rather than an unbounded UI workload.
This is not a physical-device performance benchmark.

## Professional handoff prototype

`experienceHandoff(plan, scene)` produces graphics, AV, installation-component,
zone and route CSVs, plus the exhibition layout JSON and limitations README.
Object IDs, source power, materials and visual-only provenance are retained.
Graphics dimensions are bounding dimensions, not artwork bleed/print production
specifications. CSV strings escape quotes/newlines and neutralize leading
spreadsheet formulas. JSON preserves the venue grid, POIs and experience sequence.

```sh
npx vitest run worker/test/experience-domains.test.ts
node --import tsx script/evaluate-experience.ts /tmp/scenographist-experience
```

Both authored fixtures use existing `stage` scenes to exercise today's supported
workflow. They are examples, not provider results or dedicated discipline support.
Their route length is 12 m; zone areas are 16/32/16 m²; known equipment rating is
600 W with two unknown items and one owner estimate. Geometric values are
test oracles, and time values are explicitly assumptions. No paid requests.

After owner approval: register the optional setting through the existing
registrations, add scene-rule reference checks, use ordinary scene operations
for undo/history/live sync, render polygon/route overlays through viewport-bridge,
and add panels using existing inputs/tables/provenance/cost states. Existing
export contributors can then package these same functions. Native scene saving,
editing, preset selection and integrated export UI remain outstanding; there is
no hidden activation or breaking schema change in this deliverable.
