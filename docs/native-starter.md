# Native starter assets in Studio

`shared/native/recipe.ts`, `glb.ts` and `composition.ts` implement a bounded,
versioned, Scenographist-owned producer for #373 and the pure transform/diff
portion of #379. Studio uses the same recipe to draw each saved native instance.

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

## Production shapes (#1157)

Recipe v1 also accepts `truss`, `pipe`, `drape`, `cyclorama`, `deck`, `seating`, `led_panels` and `curved_screen`. Each is a closed mesh in metres with its base at y = 0 and its front at +Z. Panel, platform and frame files keep the same bytes as before. A build from before these shapes cannot read a composition that uses one.

- `volumeM3` adds up the parts. Where truss tubes cross, the overlap counts twice.
- Curves are short flat pieces: 3° or less on a curved screen, and twelve to a drape fold.
- In Walk, a truss or a drape is one block and a curve is a line of flat blocks.

Composition v1 resolves parent-relative rigid transforms in metres with
`Rz · Ry · Rx` Euler degrees, matching existing `SOURCE_FRAME`. Definitions
are shared by ID; instances and material overrides are independent. Cycles,
missing references, duplicate IDs, excessive nesting and unknown override
features fail before projection. The specified +90° Y group at (10,0,5) puts
its local (2,0,0) child at (10,0,3). Three independently checks mixed rotations.
Regeneration preview validates expected revision, locked source/destination
ancestry and changed definitions. Removed overrides are returned for review
and make the diff inapplicable. Preview does not mutate input or stored data.

## Starting layouts (#373, #379)

While a scene holds no starter piece, **Native assets** offers three layouts from `shared/native/layouts.ts`. They use only the panel, frame and platform shapes, and call no hosted service.

| Layout | Pieces | Also saved |
| --- | --- | --- |
| Exhibition entrance | A 2 m doorway in two walls and a header, two plinths, a display wall | A display area and a visitor route, added to the scene's experience plan |
| Game corridor | Four copies of one two-wall module, 2 m clear, and a corner | Nothing |
| Film flat | A flat with a window, a side flat, a table | Two cameras, each with a shot |

Each layout is one group and one save. Copies share a shape, so one width change is previewed for all of them. A scene that is too small says what size is needed. A layout is a starting point for planning, not an approved escape route, structure or set.

Studio's Undo covers objects only. **Remove group** and **Remove this piece** take starter pieces out. A piece with a renamed, recoloured or locked part is refused until that edit is cleared. The area, route, cameras and shots stay until removed with their own tools.

## One written piece (#373)

**Native assets** also takes one sentence, such as `3 m wide, 2 m high, 0.1 m deep frame with a 2 x 1.5 m opening`. `shared/native/brief.ts` reads it with fixed rules and no model, and makes the same recipe as the buttons and the size fields.

- It knows panel (wall, flat), frame (doorway) and platform (riser, plinth), in m, cm or mm.
- Every size needs a side: wide, high (tall) or deep (thick). Only an opening may be written as width x height.
- Decimals use a point. A number such as `3.000` is refused, because it can mean three or three thousand; `0.125` is read as a decimal.
- A missing size, an unknown word or a second piece is refused with the reason. Nothing is guessed or left out silently.
- English only, one piece at a time. A parts list from a full project brief still makes plain blocks, not starter pieces.

## Studio authoring and freezing

In Advanced Studio, open **Blockout → Native assets** and choose **Add panel**,
**Add frame** or **Add platform**. A scene with an experience plan has the same
button under **Object drawing tools**. Use the metre fields to set dimensions and
placement, then **Apply native edit**. **Semantic parts** exposes per-instance
names, material choices and locks. Studio saves edits through the existing scene
revision check. Creating and editing these assets requires no hosted geometry
provider or model credentials.

A take captures the saved composition. The owner-scoped native-world service
seals its recipe JSON and GLB separately and verifies their digests on readback.
The historic v1 ZIP export remains available. See [Native composition and frozen
world inputs](native-frozen-world.md) for the storage and read contracts.

## Verification

`npm run test:client -- client/src/lib/native-geometry.test.ts client/src/lib/native-composition.test.ts --maxWorkers=1`
checks independent Khronos validation/Three decode, bounds, signed volume,
outward winding, UVs, identity/digest replay, rotated hierarchy, regeneration,
unmatched edits, locks and malformed inputs. Worker coverage is
`npm run test:worker -- worker/test/native-starter.test.ts`.

These are deterministic software fixtures. No CAD-receiver, field-device,
model, paid-service or deployed-runtime acceptance is inferred.
