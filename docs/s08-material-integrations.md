# S08 material, catalogue and segmented-part validation

## Scope and coordination

Audited refreshed main `c7eb007`, merged PRs #45 (part provenance) and #48 (Tripo segmentation), and open #58. The original one-object catalogue defect remains on that main revision, but #58 already implements full-row selection. This follow-up merges its original `30f98a3f1f575ab8bc9757e5d641dda0bb604c02` commit as a dependency and reuses its helpers. No competing row implementation or segmentation provider adapter was created. S07's #56 recovery/error handling and the geometry-only lock policy are preserved. No paid provider calls were initiated.

## Assignment and replacement contracts

- Geometry is unchanged by a material-only operation. `SceneObject.material` and `part.params.materialId` are the explicit assignment fields. A null part override inherits through mesh-region ancestors to its owning non-part object; independently authored child objects are boundaries. Direct part-ID assignment now writes the canonical override.
- Scene palette IDs must be unique. Palette initialization keeps full legacy user names within the existing 2,000-character text bound. Removing an in-use entry and unknown replacement IDs are refused. Deleted catalogue item IDs return 404.
- Material preview returns the captured revision, explicit assignment count and every actually affected resolved object/part with names and IDs. Changing its target recalculates the preview. Concurrent revisions disable Apply; the API also rejects stale writes. Scene changes invalidate late preview responses.
- Schedule rows distinguish the source asset (otherwise normalized name), exact nominal dimensions and explicit finish. Independently assigned finishes/sizes never widen a row replacement. Part regions are excluded from furniture rows.
- Catalogue preview lists full-row affected objects, skipped geometry locks, finish changes, new palette entries and detached source/part effects. Existing material assignments and notes are retained by default. An explicit checkbox opts into catalogue finishes, resolved to existing unique-name palette IDs or a new collision-safe catalogue ID. Catalogue IDs are local generic entries, not vendor product certifications.
- Replacement detaches the obsolete generated asset rather than stretching its old GLB to represent a new product. Stored source files remain available. Existing part IDs, owner names, hierarchy, overrides and visual-only provenance remain; obsolete mesh references and per-file node indices are cleared with a warning. Independent authored children are unaffected.
- Bulk material/catalogue undo and redo share bounded session history (20 actions per scene, five scenes). They use the existing atomic snapshot route, preserve both palette and object content, and reject unrelated newer edits. This is not a global keyboard undo system or persistent cross-session history. Takes retain their existing persisted restore workflow.
- Snapshot restoration validates references against the incoming palette, restores assets before explicit part bindings regardless of array order, and supports a full 500-object row in one revision. Ordinary batch limits remain unchanged; internal snapshot operation count remains bounded.

## Segmented-result integration

The existing Tripo route/queue/adapter/pricing are unchanged. Pure result processing now scopes matching to all nested mesh-region parts and records source node index, nearest mesh ancestor and an identity hint. Unique application-defined `extras.id` values or unambiguous named paths are matched first; a node index is reusable only within the same current file; a unique original part name is the final fallback. Duplicate names never select an arbitrary prior part. Replacing an asset invalidates per-file indices. Matched owner labels, hidden state, material overrides, stable IDs and user-created nested organization are retained. New mesh parts follow the nearest represented mesh ancestor when safe; cycles and ID collisions are refused/avoided.

These are conservative matching hints, not a guarantee that providers preserve identity across generations. glTF names need not be unique and `extras` is application-specific. Non-mesh grouping ancestry remains in source paths/notes; this does not claim a full generic scene-group importer. Part envelopes remain bounding-box previews, not extracted material regions or independently regenerated geometry. The segmentation price/configuration gate and unavailable part completion/regeneration remain as documented in #32.

## Preview and exchange materials

Authored layout shapes and nested isolated part envelopes use resolved palette colour/roughness/metalness. Generated meshes keep their original baked materials. Export layouts share the resolver: GLB PBR material bindings, USD display colour plus names/IDs, IFC custom name/ID properties and schedule human names plus a separate Finish ID. All packs with assignments include an authoritative `materials.json` with full palette, explicit/effective assignments, hierarchy, source hints and original provenance. Copied provider GLB/FBX/USDZ bytes remain unchanged; warnings are visible in export planning and the manifest. No native USD shader network, IFC layered material binding, material calibration or receiving-application compatibility is asserted. Scene unit contracts and generated-geometry fidelity are unchanged.

The [Khronos glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#materials) defines the metallic-roughness model and linear factors; palette hex colours are sRGB and are converted before writing factors. Node names and application-specific extras are only hints as described in the same specification.

## Acceptance evidence

Regression cases cover nested assemblies, inherited and independent surfaces, duplicate palette IDs, full owner names, unknown/deleted targets, reversed object ordering, disjoint-palette take restores, reordered/instanced source nodes, ambiguous labels and ID collisions. A 500-object row applies atomically. The pre-fix reversed-order undo case failed because restored part bindings were cleared by a later asset restore; it passes after operation ordering was corrected.

Two real Chromium flows pass through authentication, owned scenes, GLB upload/local R2, live Studio, previews, explicit apply, undo/redo, concurrent revisions and the actual export queue/download. They assert intended scope, skipped locks, preserved source IDs/names/provenance, inherited effects, target recalculation and unchanged copied provider bytes. The browser fixture is original synthetic geometry, not a paid or claimed provider generation. Component tests exercise late preview responses and scene/revision invalidation.

Final full-suite and CI evidence will be recorded here before delivery. Earlier browser setup failed because its test used an invalid project category; the fixture now uses the existing `architecture-concept` contract and checks project creation before accessing its ID. No production validation was relaxed.
