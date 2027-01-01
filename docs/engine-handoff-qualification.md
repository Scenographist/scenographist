# Engine handoff qualification

Select Godot 4, Unity 6 or Unreal Engine 5 in Engine export to issue a versioned package. The selection pins the writer profile in the stored export options before any file is queued. An earlier queued request with no writer profile retains its original writer behavior. The API still shows the original user options when reopening a package or replaying an idempotency key.

The visual file uses importer-safe node names and retains the display name and stable object ID in the node extras and engine manifest. Identity containers keep the saved parent relationship while composing the original world-space poses. Palette overrides apply per occurrence. Layout boxes and copied provider assets retain their existing fidelity labels.

The Engine export sheet reports collision from the current file plan. To make a visual review package, turn off **Collision meshes** under **Options**. The missing physics layer is visible before export and beside the completed download. The package manifest records `collision: null` and `profile.collision: "absent"`. Add level colliders in the receiver before testing walking, ramps or walls.

The default sheet shows the target and collision status. **Check files** opens the receiver settings and **Options** opens the engine selector and collision toggle. On a keyboard, use the destination arrow keys, Enter for disclosures, and Space on the collision checkbox. On a phone, tap the same controls. Re-enable collision to refresh the plan before exporting. [Desktop, 1440 × 900](evidence/godot-collision-disclosure/desktop.png) · [Phone, 390 × 844](evidence/godot-collision-disclosure/phone.png)

Godot 4.7.2 imported the visual GLB from the Chromium download as three render meshes with zero physics bodies or shapes. The same receiver imported the unmodified collision-enabled walkthrough as 12 bodies and shapes with zero render meshes. Disabling either suffix setting independently produced 12 meshes with zero bodies or shapes from the same collision GLB. The capsule climbed the ramp, stopped at the solid wall and passed the 1 m gap in the collision-enabled run. [Receiver readback and digests](receiving/2026-12-22-godot-collision-disclosure.json)

### Doors in walls (writer profile 2)

A new Engine export cuts a door out of the wall it belongs to, in both files. In `engine/collision.glb` the wall becomes one box beside each side of the door and one above it, all with the wall's object ID. In `engine/scene.glb` the wall is drawn with the hole, and the door is a node with a name, place and size but no mesh. The manifest lists every collision node of a cut wall in `collision.nodes`, and `opensWall` on the door. Games walk mode, routes and sight lines use the same rule.

A door is an opening of type door. It opens a wall when the wall is its parent, it lies flat in that wall, and some of the wall is left around it. The export plan names any other door that stands in a wall, because the player will be stopped there. A window keeps the wall solid to a player. Packages already queued or frozen with profile 1 keep their original bytes.

Godot 4.7.2 imported the walkthrough with default settings. The capsule walked through the 1 m door from both sides and stopped at a jamb it overlapped by 0.1 m. With profile 1 the same walks stopped at the wall. [Receipt with digests](receiving/2026-12-23-godot-doorways.json)

### Windows in walls (writer profile 3)

A window that passes right through its wall is now cut out of `engine/scene.glb` too, and becomes a node with no mesh and `opensWall`, like a door. `engine/collision.glb` keeps the wall closed there, so a player sees through and can't pass. The manifest lists those windows in `collision.closedOpenings` on the wall, and the export plan says so. An opening that can't be cut is named in the plan. Packages frozen with profile 1 or 2 keep their bytes.

The other packs follow the same rule for doors and windows: `previs/layout.usda`, `stage/layout.dxf` and `bim/scene.dxf`. [Measurements of revisions A and B](receiving/2026-12-25-opening-cuts.json)

| Profile v2 | Import procedure | Receiver qualification |
| --- | --- | --- |
| Godot 4 | Place `engine/scene.glb` and `engine/collision.glb` at the same origin in the receiving scene. Keep **Nodes › Use Name Suffixes** and **Use Node Type Suffixes** enabled for collision. Disabling either setting imports the collision file as meshes without physics bodies. | Godot 4.7.2 passed the synthetic contract, capsule walkthrough and two-instance LOD readback. Doors hosted in walls passed on 23 December 2026. Automatic LOD attachment remains open. |
| Unity 6 | Use a project with glTFast. Read the separate collision and bind MeshColliders through stable manifest IDs. Check metre scale and Y-up handedness conversion in that installed importer. | Structural GLB checks passed. No Unity receiver ran. |
| Unreal Engine 5 | Use Interchange glTF Import. Read the separate collision and UCX-labelled nodes through the manifest. Check centimetres, Z-up and the converted pivots in the installed importer. | Structural GLB checks passed. No Unreal receiver ran. |

The profile records colour roles and authored spot fixture intent. Normal, roughness and metallic textures are data. Base colour and emissive textures use sRGB. The [glTF 2.0 material specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#materials) defines those transfers. An 8-bit sample of 128 gives 0.5019608 as data and 0.2158605 as linearized sRGB. The normal-incidence analytic test evaluates 200 cd at 1, 2 and 4 m and yields 200, 50 and 12.5 lx before display conversion. The engine fixture intent contains no calibrated intensity, OCIO configuration or emitted GLB lights. The existing USD light approximations and palette preview are separate from physical measurements.

## Offline verification

The inventory names the recipient, intended use, profile, take digest, revision, publication sequence, settings and rights digests and every file's path, writer, size and SHA-256. The operator supplies the inventory digest through an independently trusted channel. The CLI checks the delivered bytes and their dependency graph without a network resolver. A receipt establishes that the given files resolved offline for the named scope. Application opening, function, rights approval and production use require separate evidence.

```sh
node --import tsx scripts/receiving/portable-fixture.ts /tmp/engine-delivery
mv /tmp/engine-delivery/package /tmp/engine-delivery-relocated
node --import tsx script/verify-portable-handoff.ts /tmp/engine-delivery/inventory.json /tmp/engine-delivery-relocated TRUSTED_SHA256
usdchecker /tmp/engine-delivery-relocated/usd/scene.usda
GODOT=/path/to/pinned/godot bash scripts/receiving/run_godot.sh /tmp/godot-handoff
node scripts/receiving/check_engine_glb.mjs /tmp/godot-handoff/packages/walk
```

Supported inputs are GLB or glTF with resolvable package-relative buffers and supported texture resources, text USDA layers inside the approved tree and explicitly declared editorial resources. A USDZ package is read in place: its text layers, textures and sounds must resolve to its own members, every member must be used, and members must be stored, aligned and match their checksums. A USDZ holding a binary USD layer, which generation providers may return, is held because its references cannot be read here. So is a layer with a value clip template, which names numbered files by a text pattern. Opaque USD, non-package URLs, unsupported extensions and missing resources are held. The verifier checks declared 2D image dimensions before a receiver decodes them. It retains authored package bytes and never runs a script or an embedded resource. It does not generate server-side manifests, resolve rights grants or rewrite references in received files.

Since #560 a real export runs the file-reference part of this check on every GLB and USDA file as it is written. A file that points outside the package, at the network, or at a file the package does not list is not kept. The package then fails and names the file and what it needs. A damaged GLB and a texture above the size budget are held the same way. A box that stands for a generated object names its source mesh as a label; the package already says when that mesh is not in it, so the label does not hold the package. A USDZ copy from a provider is held when one of its text layers names a file the USDZ does not hold. An FBX, a binary USD layer and a USDZ this reader cannot follow are passed on unchecked, and the package's limitations name the first five of each kind and count the rest. The owner chose this notice over stopping the export on 29 December 2026.

## Evidence

The [receiver receipt](receiving/2026-12-21-engine-handoff.json) records the exact synthetic Godot package files, binary digest, shape and render counts, imported LODs and negative controls. Godot found 5, 12 and 2 collider bodies in the contract, walkthrough and LOD fixtures, with 9, 13 and 2 visible mesh instances. No profiled visual node was renamed or hidden. The capsule climbed the 0.6 m landing, stopped against the solid wall and passed the explicit 1 m gap. It remained blocked at the hosted door geometry from both sides. The six Godot, Unity and Unreal GLBs had zero errors and zero warnings in Khronos glTF Validator 2.0.0-dev.3.10. Apple USD Tools 0.25.2 accepted the nested text stage after package relocation. This evidence covers the synthetic package revisions in the receipt.
