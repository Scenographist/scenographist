"""Import one MVR, then a second into the same BlenderDMX show, and dump the fixtures.

Runs inside Blender with the BlenderDMX extension enabled:
  python blenderdmx_reimport.py -- <first.mvr> <second.mvr> <out.json>
Both imports use the extension's staged importer with the same defaults as
blenderdmx_readback.py. The dump lists, after each import, every fixture's
UUID, user fixture name, fixture id, Blender object name, mode and DMX break,
so a re-import shows whether a fixture is updated in place (same UUID),
added, or left behind.
"""
import json
import sys

import bpy  # first: sets up Blender's module paths
import addon_utils  # noqa: E402

argv = sys.argv[sys.argv.index("--") + 1 :]
first, second, out = argv
EXT = "bl_ext.user_default.open_stage_blender_dmx"
if not addon_utils.check(EXT)[1]:
    addon_utils.enable(EXT, default_set=True)
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
dmx = bpy.context.scene.dmx
if not dmx.collection:
    dmx.new()


def run(src):
    for _ in dmx.addMVR_steps(src, import_focus_points=True, import_fixtures=True, import_trusses=True,
                              import_scene_objects=True, import_supports=True, import_projectors=True,
                              import_video_screens=True, use_high_mesh=False):
        pass
    bpy.context.view_layer.update()
    return sorted(
        ({"uuid": f.uuid.upper(), "userFixtureName": getattr(f, "user_fixture_name", None), "fixtureId": f.fixture_id,
          "name": f.name, "mode": f.mode,
          "patch": [f"{b.universe}.{b.address}" for b in f.dmx_breaks]} for f in dmx.fixtures),
        key=lambda r: (r["fixtureId"], r["uuid"]),
    )


result = {"first": run(first), "second": run(second)}
with open(out, "w") as fh:
    json.dump(result, fh, indent=1)
print(f"{len(result['first'])} fixtures after the first import, {len(result['second'])} after the second")
