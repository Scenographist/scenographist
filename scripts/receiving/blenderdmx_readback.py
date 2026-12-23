"""Import an MVR with BlenderDMX (default import options) and dump what arrived.

Runs inside Blender with the BlenderDMX extension enabled:
  python blenderdmx_readback.py -- <rig.mvr> <out.json>
Calls the extension's own staged importer (scene.dmx.addMVR_steps), which the
"Import MVR" operator drives from a modal timer; background mode has no event
loop, so the steps are exhausted here directly with the operator's defaults.
"""
import json
import platform
import sys

import bpy  # first: sets up Blender's module paths
import addon_utils  # noqa: E402

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
src, out = argv[0], argv[1]
EXT = "bl_ext.user_default.open_stage_blender_dmx"

loaded, enabled = addon_utils.check(EXT)
if not enabled:
    addon_utils.enable(EXT, default_set=True)
version = next(
    (m.bl_info.get("version") for m in addon_utils.modules() if m.__name__ == EXT),
    None,
)
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)

scene = bpy.context.scene
dmx = scene.dmx
# The import dialog does this (util.ensure_dmx_collection_later): an empty
# file gets a new show before the import runs.
if not dmx.collection:
    dmx.new()
steps = dmx.addMVR_steps(
    src,
    import_focus_points=True,
    import_fixtures=True,
    import_trusses=True,
    import_scene_objects=True,
    import_supports=True,
    import_projectors=True,
    import_video_screens=True,
    use_high_mesh=False,
)
for _ in steps:
    pass
# Evaluate parenting and constraints before reading world matrices.
bpy.context.view_layer.update()


def mat(m):
    return [[round(m[r][c], 9) for c in range(4)] for r in range(4)]


def props(idblock):
    return {k: str(idblock[k]) for k in idblock.keys() if not k.startswith("_")}


def aim_of(root, head):
    for ob in (head, root):
        if ob is None:
            continue
        for c in ob.constraints:
            if c.type in ("TRACK_TO", "LOCKED_TRACK", "DAMPED_TRACK") and c.target:
                return {
                    "object": ob.name,
                    "constraint": c.type,
                    "trackAxis": c.track_axis,
                    "matrixWorld": mat(ob.matrix_world),
                }
    return None


fixtures = []
for f in dmx.fixtures:
    objs = {o.name: o.object for o in f.objects if o.object is not None}
    root, target = objs.get("Root"), objs.get("Target")
    fixtures.append(
        {
            "name": f.name,
            "userFixtureName": getattr(f, "user_fixture_name", None),
            "uuid": f.uuid,
            "fixtureId": f.fixture_id,
            "fixtureIdNumeric": f.fixture_id_numeric,
            "unitNumber": getattr(f, "unit_number", None),
            "profile": f.profile,
            "mode": f.mode,
            "breaks": [
                {"break": b.dmx_break, "universe": b.universe, "address": b.address}
                for b in f.dmx_breaks
            ],
            "rootMatrixWorld": mat(root.matrix_world) if root else None,
            "rootParent": root.parent.name if root and root.parent else None,
            "rootConstraints": [c.type for c in root.constraints] if root else [],
            "headConstraints": [c.type for c in objs["Head"].constraints]
            if "Head" in objs
            else [],
            # The object BlenderDMX aims at the target, and the axis it aims.
            "aim": aim_of(root, objs.get("Head")),
            "targetWorld": list(target.matrix_world.translation) if target else None,
            "targetProps": props(target) if target else {},
            "useTarget": bool(getattr(f, "use_target", False)),
            "rootProps": props(root) if root else {},
        }
    )
record = {
    "tool": "BlenderDMX",
    "toolVersion": ".".join(map(str, version)) if version else None,
    "blender": bpy.app.version_string,
    "blenderBuildHash": bpy.app.build_hash.decode(),
    "platform": platform.platform(),
    "importer": "scene.dmx.addMVR_steps (defaults of dmx.import_mvr_into_scene)",
    "source": src.rsplit("/", 1)[-1],
    "unitScale": scene.unit_settings.scale_length,
    "fixtures": fixtures,
    "groups": [
        {"name": g.name, "dump": getattr(g, "dump", "")} for g in getattr(dmx, "groups", [])
    ],
    "collections": sorted(c.name for c in bpy.data.collections),
    "rootObjects": sorted(o.name for o in bpy.data.objects if not o.parent),
    "sceneProps": props(scene),
    # Does any source provenance from the MVR UserData survive anywhere?
    "provenanceFound": any(
        "provenance" in str(v).lower() or "provenance" in k.lower()
        for idb in [scene, *bpy.data.objects, *bpy.data.collections]
        for k, v in idb.items()
    ),
}
with open(out, "w") as fh:
    json.dump(record, fh, indent=1)
print(f"{len(fixtures)} fixtures read back from {record['source']}")
