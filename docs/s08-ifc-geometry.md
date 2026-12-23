# IFC geometry and material handoff — S08, roadmap 2

Scenographist exports a limited IFC4 layout handoff. It is not a complete BIM authoring system. Exact reconstruction of an authored preset is distinct from BIM semantic completeness, dimensional verification of a generated object, or engineering/fabrication suitability.

## Audit and resulting contract

The previous writer already used metres, a right-handed `(x, y, z) → (x, −z, y)` conversion and complete X-then-Y-then-Z rotation. The remaining defect was its body geometry: every object became an enclosing rectangular extrusion, including ramps and stairs. These conventions and existing deterministic 22-character GlobalIds are preserved.

Supported authored geometry now includes:

- Box, wall without declared opening children, platform and rectangular column: their nominal preset box.
- Ramp: its triangular side profile swept across the declared width.
- Stair and stepped platform: their declared stepped/landing profile, using the existing build-sheet parametric source. These are nominal filled preset bodies, not hollow fabrication assemblies or material takeoff quantities.

A source GLB or visual-only provenance always produces a labelled bounding-box proxy. Unsupported kinds (including scale figures and massing volumes), malformed/oversized stair definitions and walls with unsupported opening cuts also remain explicit proxies. The source provenance is retained independently from `GeometryRepresentation`. The IFC file’s geometric fidelity is `visual_only` whenever any body is a proxy, even when a source object was authored with `exact` provenance.

Since 23 December 2026, new exports write authored walls as `IfcWall` with real opening voids ([IFC site exchange](ifc-site-exchange.md)); the rest of this record describes the earlier profile. In that profile all products retain `IfcBuildingElementProxy`: no unsupported wall/slab/stair classification, structural connection, host/void/fill semantics, material grade or complete BIM model is invented. The earlier `ViewDefinition [ReferenceView]` header claim is removed; schema validation does not constitute MVD certification.

## Coordinates, identity and hierarchy

Source positions are nominal box centres in metres. Existing IFC placements use the rotated nominal base; body coordinates account for that offset. Profile axes explicitly map depth/height to local IFC −Y/+Z and sweep along width. The independent checker verifies complete rotated world bounds, volumes and placement matrices, including nested source parents, pitch, yaw and roll.

Scene poses are world poses even when `parentId` is set. Products therefore retain world placements relative to the storey, avoiding a second parent transform. Project → site → building → storey remains a spatial hierarchy. Nested `IfcGroup` / `IfcRelAssignsToGroup` relationships preserve the source organizational hierarchy without pretending it is structural composition. Source parent identifiers remain properties; an omitted/hidden parent produces a warning while its visible child keeps its world pose. Part nodes and splat worlds retain the existing geometry-exclusion policy.

Product tags preserve source IDs. Existing stable GlobalIds remain unchanged across order/revision changes; new group and association identities use separate deterministic seeds. IDs are checked for uniqueness and valid IFC compression. This retains the existing identifier algorithm, not a new cryptographic identity scheme.

## Materials and schedule associations

`IfcMaterial` and `IfcRelAssociatesMaterial` now associate scene finish designations by their exact IDs. Shared IDs share one material; independent IDs remain separate even when names match. Material names stay complete in `IfcMaterial.Description` and the existing `MaterialName` IfcText property. Native `IfcMaterial.Name` is an IfcLabel, so it uses at most 255 Unicode code points; export planning explicitly warns about the bounded label. Non-BMP Unicode uses STEP X4 encoding. Names, geometry provenance and source assets remain unchanged.

These are uncalibrated scene finishes, without native material layers, constituent construction, physical grades, thermal/structural properties or native part-material baking. Part overrides are explicitly excluded from native proxy-body/constituent bindings; existing material metadata remains available.

The existing FF&E schedule CSV keeps its columns and metre dimensions. `bim/schedule-map.json` adds logical CSV record numbers (header = record 1), grouping keys, object IDs, IFC GlobalIds, material IDs and complete material names. The same key is recorded on corresponding IFC products. It uses the existing schedule grouping by asset/name, exact nominal size and finish, without adding a parallel grouping rule or claiming a structural bill of quantities.

## Numeric and processing limits

IFC writes 12 decimal places where needed and declares a `1e-9 m` representation precision. Supported object dimensions range from `1e-6 m` to `10,000 m`; source positions are bounded to ±10,000,000 m. Stair reconstruction is limited to 128 steps; a file has a 20,000-profile-point budget and the existing 500-object cap. Non-finite transforms, duplicate IDs, cycles and dimensions below numeric resolution are rejected clearly before queuing instead of silently becoming zero-sized geometry. Unsupported parametric features use warning-labelled proxies. No scene edits or provider calls are performed by export.

Receiver tolerances can differ. The independent small-feature tessellation uses a `1e-10 m` kernel precision setting; this does not establish the behavior of a professional receiving application at its defaults. The IFC precision declaration is an export tolerance, not a promise of surveyed accuracy or georeferencing.

## Independent evidence

`node --import tsx scripts/ifc-fixtures.ts <directory>` generates an original provider-free corpus and its source/schedule records. Run `python scripts/verify_ifc_geometry.py <directory>` in the existing pinned parser environment. The same corpus/checker is included in the existing `export-parsers` CI job; no duplicate parser pipeline is added. IfcOpenShell 0.9.0.post1 performs schema and EXPRESS-rule validation plus native geometric tessellation. Its EXPRESS helper requires the pinned test-only pytest 8.4.2 dependency.

The checker derives profiles, rotations, volumes and extents independently from the source fixture rather than importing exporter geometry helpers. Observed local readback: **12 visible products, four native materials, four organizational groups, zero schema/EXPRESS errors, zero failed assertions**. It verifies source/reordered identifiers, world placements, material scopes/full Unicode names, schedule records and generated/unsupported labels.

| Body | Analytic volume (m³) | Read-back volume (m³) | Tessellated triangles |
| --- | ---: | ---: | ---: |
| Authored box | 0.3375 | 0.3375000000000008 | 12 |
| Ramp | 3 | 3 | 8 |
| Stair + landing | 4.032 | 4.032000000000004 | 64 |
| Stepped platform | 2.56 | 2.560000000000003 | 36 |
| One-micrometre-height box | 0.000000000006 | 0.000000000006000000120867817 | 12 |
| 1,000 × 2,000 × 3,000 m box | 6,000,000,000 | 6,000,000,000 | 12 |

The complete existing multi-format parser suite also reports zero failures (IFC, MVR/GDTF, DXF, USD and GLB). The Chromium regression drives Studio’s actual export preview and queue/private R2 downloads, verifies visible proxy/BIM limitations, supported profile bodies, material/group associations and CSV/IFC identity mapping, and checks that the source scene is unchanged. Worker regressions include malformed/oversized profiles, unapplied openings, generated geometry, small dimensions, cycles/duplicate IDs, stable identifiers, native Unicode materials and a real HTTP rejection before enqueueing below-resolution geometry.

No Vectorworks, Revit, Archicad or other professional receiving-application import has been performed for this IFC change. Parser/kernel acceptance alone does not establish interoperability. Receiver-specific imports, complete BIM semantics, engineering review and unsupported geometry remain separate acceptance boundaries.

## Primary references

- [IFC4 ADD2 TC1 IfcExtrudedAreaSolid](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2_TC1/HTML/schema/ifcgeometricmodelresource/lexical/ifcextrudedareasolid.htm) and [IfcArbitraryClosedProfileDef](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2_TC1/HTML/schema/ifcprofileresource/lexical/ifcarbitraryclosedprofiledef.htm).
- [IfcLocalPlacement](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2_TC1/HTML/schema/ifcgeometricconstraintresource/lexical/ifclocalplacement.htm).
- [IfcMaterial](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2_TC1/HTML/schema/ifcmaterialresource/lexical/ifcmaterial.htm) and [IfcRelAssociatesMaterial](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2_TC1/HTML/schema/ifcproductextension/lexical/ifcrelassociatesmaterial.htm).

Local validation on the independent IFC branch: **629 Worker tests / 49 files**, **135 client tests / 24 files**, all TypeScript targets, production build and **32 Chromium tests passed / two optional external-asset skips** (2.1 minutes). The final numeric-overflow guard was subsequently covered by the complete 629-test Worker run and repeated independent multi-format readback with zero failures. The browser fixture also passed in isolation (2.2 seconds) and in the complete suite (1.1 seconds). Published-head CI is recorded in the PR and roadmap after execution.
