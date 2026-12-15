# Native starter producer and composition preview

`shared/native/recipe.ts`, `glb.ts` and `composition.ts` implement a bounded,
versioned, Scenographist-owned producer for #373 and the pure transform/diff
portion of #379. This is an engineering foundation, not a completed Studio
creation workflow, asset admission, native CAD kernel or frozen-take protocol.

Recipe v1 accepts panel, platform and centered-opening frame, explicit metre
dimensions (1 mm–100 m), a stable recipe ID and integer revision. A frame must
retain at least 1 mm on every side. The frame's posts and rails do not overlap.
The 3 × 2 × .1 m frame with a 2 × 1.5 m opening has volume .300 m³.

Native feature IDs are `native:<recipeId>:<body|left|right|bottom|top>`.
Material slots append `:surface`. Root/parent identity, feature identity and
material slots are emitted in GLB node extras. Existing `glbParts` recovers
these through its declared-ID path before considering display names. Arrays
keep drawing order; canonical JSON sorts object keys. Recipe and derived GLB
bytes are separately SHA-256 hashed. No timestamps or random seeds enter
generation. Exact inputs reproduce exact bytes in a pinned evaluator.

GLB has indexed metric positions, outward flat normals, UV seams, material
bindings and POSITION bounds measured from the actual Float32 vertices.
The existing layout/proxy writer and historical exports are unchanged.
Authored geometry is labelled **unreviewed**, not certified fabrication data.

Composition v1 resolves parent-relative rigid transforms in metres with
`Rz · Ry · Rx` Euler degrees, matching existing `SOURCE_FRAME`. Definitions
are shared by ID; instances and material overrides are independent. Cycles,
missing references, duplicate IDs, excessive nesting and unknown override
features fail before projection. The specified +90° Y group at (10,0,5) puts
its local (2,0,0) child at (10,0,3). Three independently checks mixed rotations.
Regeneration preview validates expected revision, locked source/destination
ancestry and changed definitions. Removed overrides are returned for review
and make the diff inapplicable. Preview does not mutate input or stored data.

## Integration boundary and next owner action

#374 still exposes the historical v1 proxy publication on this base. Before
Studio persistence or node dispatch, agree with Account C: pin recipe and mesh
digests independently, reference stable instance+feature IDs and parent-local
transforms, reuse metres/right-handed/Y-up, and authorize each asset read by
project. A producer hash alone is neither a release receipt nor permission to
read bytes. Do not silently add these fields to historical take v1.

Next slices must wire explicit Preview → revision-checked Apply/replay/undo,
native-part regeneration and authenticated asset admission before claiming
the end-to-end acceptance for #373/#379/#32/#41. No hosted geometry or
segmentation service should be reactivated. General planar CAD, analytic
bores, streaming and STEP assemblies remain separate B2 tasks.

## Verification

`npm run test:client -- client/src/lib/native-geometry.test.ts client/src/lib/native-composition.test.ts --maxWorkers=1`
checks independent Khronos validation/Three decode, bounds, signed volume,
outward winding, UVs, identity/digest replay, rotated hierarchy, regeneration,
unmatched edits, locks and malformed inputs. Worker coverage is
`npm run test:worker -- worker/test/native-starter.test.ts`.

These are deterministic software fixtures. No CAD-receiver, field-device,
model, paid-service or deployed-runtime acceptance is inferred.
