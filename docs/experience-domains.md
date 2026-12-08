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
- Explicit assumed walking speed, dwell and sequence durations. Derived travel
  time must remain representable: overflow or positive-duration underflow fails
  instead of becoming unknown or instantaneous in a handoff. Grid candidates
  likewise reject nonfinite inputs/results. These guards add no minimum walking-
  speed assumption. Unknown remains
  null; no crowd capacity, behavior prediction or occupancy certification.

All planning analyses, including the handoff path, first reuse the shared
source-scene validator: finite supported poses/dimensions and bounds, unique
object IDs and at most 1,000 objects, including hidden ones. Validation runs
before reference maps, footprints or geometry work, so duplicate IDs cannot
replace a source material and invalid dimensions cannot become null JSON fields.
The existing bounded planner pose/size limits also apply to these handoffs.

Analysis has a conservative two-million-comparison work budget and returns at
most 1,000 conflict details with full count/truncation flags. It rejects more
complex input with a clear budget error rather than an unbounded UI workload.
This is not a physical-device performance benchmark.

## Professional handoff prototype

`experienceHandoff(plan, scene)` produces graphics, AV, installation-component,
zone and route CSVs, plus the exhibition layout JSON and limitations README.
Object IDs, source power, materials and visual-only provenance are retained.
Scene-object references are opaque keys: leading/trailing whitespace and Unicode
are preserved exactly as accepted by the source scene, rather than trimmed into
a different ID. Planning entity IDs keep their existing normalization.
The additive `material-assignments.csv` has one row per registered equipment
object, with stable material keys, optional palette labels and explicit/inherited/
unassigned status. It reuses the existing part material resolver; organizational
parents never cause ordinary authored children to inherit a finish. A caller may
provide existing scene settings to resolve palette names; without them the stable
key remains the label. No physical material specification or purchasing quantity
is inferred from assembly/part rows.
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

## Proposed integration contract (owner decision still pending)

For either architecture, keep the current scene object registry and use the
portable plan's profile to select journey or exhibition defaults. With optional
presets, project creation keeps an explicitly chosen supported discipline; it
must not infer a discipline from a project title or silently rewrite old scenes.
The proposed versioned setting would be opt-in on existing scenes, validated
against object IDs and changed through ordinary operations so revisions, undo,
permissions and live sync remain shared. Export contributors can package the
same deterministic schedules only when a plan exists. This proposal does not
register that setting, add a creation option, migrate documents or activate a
lens before the owner chooses scope.

A dedicated-discipline decision would additionally require the enum/API and all
exhaustive consumers, project navigation/category/default-pack mappings, legacy
scene reassignment policy and connector compatibility to be approved together.
The present modules and handoff functions are reusable under either decision.

The original two profile fixtures now emit 16 files. The independent geometry
corpus retains its five original cases, adds one material-hierarchy fixture and
emits 53 files. Its CPython reader checks material keys/labels, inherited versus
explicit finishes, unassigned authored children and visual-only provenance; six
negative controls include changed material inheritance and forged provenance.
These are authored offline/local-browser checks, not live provider, professional
application, human-behavior or regulatory evaluations.

## Visibility and inventories

Visible plan obstacles use the Studio part-tree rule: a hidden part flag or a
hidden part/mesh owner hides its descendant parts. Independent authored objects
remain a visibility boundary even when grouped under another object. Journey
conflicts and exhibition equipment visibility use that same effective state.
This is a snapshot of visible plan-box geometry; hiding an item does not certify
that a physical obstruction has been removed. Equipment, material assignments
and indicative power inventories retain all explicitly referenced items,
including hidden items. A viewport toggle does not remove a scheduled load or
material requirement.
