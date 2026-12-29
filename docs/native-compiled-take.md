# Compiled native take: field specification (#445)

`GET /api/takes/{id}/native-world/v1/compiled` returns this form. `compileFrozenNativeTake()` in `shared/native/frozen-take.ts` derives it from a sealed native take. For sealing, storage and routes, see [Native composition and frozen world inputs](native-frozen-world.md).

The bytes are canonical JSON. The compiled form is derived and never edited: it has no write route, and deleting the stored object and reading again produces the same bytes. Any change to what is listed here needs a new `contract` version.

## Fields

"Derived from" names the field of the take manifest (`scenographist.native-world-take/v1`, #374). Only the two **computed** fields hold values the manifest does not. `[]` is a list item and `*` a feature ID.

| Field | Meaning | Derived from |
| --- | --- | --- |
| `contract` | `scenographist.compiled-native-world-take/v1`, or `/v2` when `scene` is there | constant |
| `takeDigest` | SHA-256 of the canonical manifest this was derived from | digest of the whole manifest |
| `frame.units` | `metres` | `frame.units` |
| `frame.upAxis` | `Y` | `frame.upAxis` |
| `frame.handedness` | `right` | `frame.handedness` |
| `frame.rotation.units` | `degrees` | `frame.rotation.units` |
| `frame.rotation.order` | `XYZ`: R = Rz · Ry · Rx | `frame.rotation.order` |
| `frame.size` | `extents` | `frame.size` |
| `source.projectId` | project | `source.projectId` |
| `source.sceneId` | scene | `source.sceneId` |
| `source.takeId` | take | `source.takeId` |
| `source.sceneRevision` | scene revision the take froze | `source.sceneRevision` |
| `materials[].id` | durable material ID; sorted by ID | `materials[].id` |
| `materials[].name` | label | `materials[].name` |
| `materials[].color` | sRGB hex colour | `materials[].color` |
| `materials[].roughness` | 0 to 1 | `materials[].roughness` |
| `materials[].metalness` | 0 to 1 | `materials[].metalness` |
| `definitions[].id` | definition ID; sorted by ID | `definitions[].id` |
| `definitions[].revision` | recipe revision | `definitions[].revision` |
| `definitions[].recipe.sha256` | SHA-256 of the canonical recipe JSON | `definitions[].recipe.sha256` |
| `definitions[].recipe.byteLength` | its length in bytes | `definitions[].recipe.byteLength` |
| `definitions[].recipe.mediaType` | its media type | `definitions[].recipe.mediaType` |
| `definitions[].mesh.sha256` | SHA-256 of the GLB | `definitions[].mesh.sha256` |
| `definitions[].mesh.byteLength` | its length in bytes | `definitions[].mesh.byteLength` |
| `definitions[].mesh.mediaType` | its media type | `definitions[].mesh.mediaType` |
| `definitions[].features[].id` | stable feature ID | `definitions[].features[].id` |
| `definitions[].features[].parentFeatureId` | parent feature | `definitions[].features[].parentFeatureId` |
| `definitions[].features[].materialSlotId` | material slot | `definitions[].features[].materialSlotId` |
| `definitions[].features[].name` | label from the recipe | `definitions[].features[].name` |
| `definitions[].features[].center` | centre in definition space, metres | `definitions[].features[].center` |
| `definitions[].features[].size` | full extents, metres | `definitions[].features[].size` |
| `definitions[].bounds.min` | lowest corner in definition space, metres | `definitions[].bounds.min` |
| `definitions[].bounds.max` | highest corner | `definitions[].bounds.max` |
| `definitions[].volumeM3` | computed solid volume, m³ | `definitions[].volumeM3` |
| `definitions[].provenance` | `authored` | `definitions[].provenance` |
| `definitions[].fidelity` | `unreviewed` | `definitions[].fidelity` |
| `instances[].id` | durable instance ID; sorted by ID | `composition.instances[].id` |
| `instances[].definitionId` | definition, or null for a group | `composition.instances[].definitionId` |
| `instances[].parentId` | parent instance, or null | `composition.instances[].parentId` |
| `instances[].position` | `[x, y, z]` relative to the parent, metres | `composition.instances[].position` |
| `instances[].rotation` | `[x, y, z]` relative to the parent, degrees | `composition.instances[].rotation` |
| `instances[].locked` | edit lock | `composition.instances[].locked` |
| `instances[].materialOverrides.*` | material ID, or null, per feature ID | `composition.instances[].materialOverrides` |
| `instances[].partEdits.*.name` | edited label per feature ID; absent when none | `composition.instances[].partEdits` |
| `instances[].partEdits.*.locked` | part lock per feature ID; absent when none | `composition.instances[].partEdits` |
| `instances[].worldMatrix` | 16 numbers, column-major, definition space to world | **computed** from `position`, `rotation` and `parentId` up the ancestry |
| `instances[].mesh.sha256` | mesh of the definition; `mesh` is null for a group | `definitions[].mesh.sha256` by `definitionId` |
| `instances[].mesh.byteLength` | its length | `definitions[].mesh.byteLength` |
| `instances[].mesh.mediaType` | its media type | `definitions[].mesh.mediaType` |
| `instances[].parts[].featureId` | feature ID; empty list for a group | `definitions[].features[].id` |
| `instances[].parts[].name` | edited label, else the recipe's | `partEdits`, else `definitions[].features[].name` |
| `instances[].parts[].locked` | part lock, else false | `partEdits` |
| `instances[].parts[].parentFeatureId` | parent feature | `definitions[].features[].parentFeatureId` |
| `instances[].parts[].materialSlotId` | material slot | `definitions[].features[].materialSlotId` |
| `instances[].parts[].materialOverride` | material ID, or null | `materialOverrides` by feature ID |
| `instances[].openingCorners` | four world points of a frame's opening, on its middle plane: bottom left, bottom right, top right, top left; null for anything else | **computed** from the recipe's `height`, `openingWidth` and `openingHeight`, and `worldMatrix` |
| `cameraLighting.cameras[].id` | scene object ID; sorted by ID | `cameraLighting.cameras[].id` |
| `cameraLighting.cameras[].name` | label | `cameraLighting.cameras[].name` |
| `cameraLighting.cameras[].position` | absolute `{x, y, z}`, metres | `cameraLighting.cameras[].position` |
| `cameraLighting.cameras[].rotation` | absolute `{x, y, z}`, degrees | `cameraLighting.cameras[].rotation` |
| `cameraLighting.cameras[].visible` | visibility | `cameraLighting.cameras[].visible` |
| `cameraLighting.cameras[].optics` | lens and sensor settings, copied whole | `cameraLighting.cameras[].optics` |
| `cameraLighting.fixtures[].id` | scene object ID; sorted by ID | `cameraLighting.fixtures[].id` |
| `cameraLighting.fixtures[].name` | label | `cameraLighting.fixtures[].name` |
| `cameraLighting.fixtures[].position` | absolute `{x, y, z}`, metres | `cameraLighting.fixtures[].position` |
| `cameraLighting.fixtures[].rotation` | absolute `{x, y, z}`, degrees | `cameraLighting.fixtures[].rotation` |
| `cameraLighting.fixtures[].visible` | visibility | `cameraLighting.fixtures[].visible` |
| `cameraLighting.fixtures[].lighting` | fixture settings, copied whole; `positionId` names an entry in `positions` or is null | `cameraLighting.fixtures[].lighting` |
| `cameraLighting.positions[].id` | scene object ID; sorted by ID | `cameraLighting.positions[].id` |
| `cameraLighting.positions[].name` | label | `cameraLighting.positions[].name` |
| `cameraLighting.positions[].position` | absolute `{x, y, z}`, metres | `cameraLighting.positions[].position` |
| `cameraLighting.positions[].rotation` | absolute `{x, y, z}`, degrees | `cameraLighting.positions[].rotation` |
| `cameraLighting.positions[].visible` | visibility | `cameraLighting.positions[].visible` |
| `cameraLighting.positions[].support` | rig settings, copied whole | `cameraLighting.positions[].support` |
| `scene.objects[].id` | scene object ID; sorted by ID | `scene.objects[].id` |
| `scene.objects[].name` | label | `scene.objects[].name` |
| `scene.objects[].kind` | object kind | `scene.objects[].kind` |
| `scene.objects[].parentId` | parent object, or null | `scene.objects[].parentId` |
| `scene.objects[].position` | absolute `{x, y, z}` of the box centre, metres | `scene.objects[].position` |
| `scene.objects[].rotation` | absolute `{x, y, z}`, degrees | `scene.objects[].rotation` |
| `scene.objects[].size` | full extents, metres | `scene.objects[].size` |
| `scene.objects[].visible` | visibility | `scene.objects[].visible` |
| `scene.objects[].provenance` | `exact` or `visual only` | `scene.objects[].provenance` |
| `scene.objects[].params` | the kind's params, copied whole; a storage key becomes `sha256:<digest>`, or null in a proxy | `scene.objects[].params` |
| `scene.objects[].materialId` | material key in effect, or null; it may name a material that is not in the palette | `scene.objects[].materialId` |
| `scene.objects[].fidelity` | `authored`: drawn from kind, size and params. `file`: needs `files`. `proxy`: a box the designer chose | `scene.objects[].fidelity` |
| `scene.objects[].files[].role` | `asset`, or the param that names the file | `scene.objects[].files[].role` |
| `scene.objects[].files[].sha256` | an entry of `scene.files` | `scene.objects[].files[].sha256` |
| `scene.files[].sha256` | SHA-256 of the stored bytes; sorted by it | `scene.files[].sha256` |
| `scene.files[].byteLength` | its length | `scene.files[].byteLength` |
| `scene.files[].mediaType` | its media type | `scene.files[].mediaType` |
| `scene.files[].textures[].image` | index in the GLB's `images` | `scene.files[].textures[].image` |
| `scene.files[].textures[].sha256` | SHA-256 of the image bytes inside the file | `scene.files[].textures[].sha256` |
| `scene.files[].textures[].byteLength` | its length | `scene.files[].textures[].byteLength` |
| `scene.files[].textures[].mediaType` | its media type | `scene.files[].textures[].mediaType` |
| `scene.materials[].id` | palette materials the objects use; sorted by ID | `scene.materials[].id` |
| `scene.materials[].name` | label | `scene.materials[].name` |
| `scene.materials[].color` | sRGB hex colour | `scene.materials[].color` |
| `scene.materials[].roughness` | 0 to 1 | `scene.materials[].roughness` |
| `scene.materials[].metalness` | 0 to 1 | `scene.materials[].metalness` |
| `scene.collision[].objectId` | object the shape belongs to; sorted by ID. A wall with doors has several shapes | `scene.collision[].objectId` |
| `scene.collision[].shape` | `box`, or `wedge` for a ramp | `scene.collision[].shape` |
| `scene.collision[].position` | centre, metres | `scene.collision[].position` |
| `scene.collision[].rotation` | degrees | `scene.collision[].rotation` |
| `scene.collision[].size` | full extents, metres | `scene.collision[].size` |
| `scene.collision[].visualOnly` | true when the shape is the box of an uploaded or generated mesh | `scene.collision[].visualOnly` |

`cameraLighting` is absent when the take has no cameras or lighting. `scene` is absent when the take has no other objects, and in every take frozen before #374 added it; those stay `v1` with the same bytes. No field comes from the playback score (#380): this version does not carry scores.

## IDs

The instance IDs are the manifest's, and each instance's `parts` are the features of its definition. `worker/test/native-q1-opening.test.ts` checks both for Q1 takes A and B. It also fails if a compiled field is missing from the table above, or the reverse.

## Opening corners for the render check

`tests/fixtures/native-takes/q1-opening-corners.json` holds the opening's corners in Q1 takes A and B, for #391 to project through the fixed camera. They come from the compiled takes; the same test regenerates them and the two digests that bind them. In these takes B is 2.20 m wide and A 2.00 m, and B's opening is centred 0.5 m further along +Z.

When a test reports a different digest, find out what changed in the recipe, the evaluator or the fixture poses before updating the file.

## Limits

- The Q1 takes contain the framed opening only, not the rooms, exhibits, cameras or lights of the three-room fixture.
- The still recipe in `native/render` reads this form (see its README), with no other scene input. It draws the objects of `v2` from their kind and size, and uploaded or generated models from `scene.files`. A model it cannot read stays a stand-in. Its tests also use a local synthetic take, for meshes with textures, score tracks and manual cues. Frames cannot follow a score's cues yet.
- `worldMatrix` uses the runtime's sine and cosine. The bytes repeat within a runtime. Different JavaScript engines have not been compared.

## Rollback

Revert the commit. This adds a document, a fixture and tests; the compiler and stored data are unchanged.
