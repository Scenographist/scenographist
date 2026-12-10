"""Run blenderdmx_readback.py, then add each fixture's loaded DMX channels.

Runs inside Blender with BlenderDMX enabled:
  python blenderdmx_modes.py -- <rig.mvr> <out.json>
Writes <out.json> as blenderdmx_readback.py does, with "channels" (attribute
names in footprint order) and "footprint" (the channel count of its DMX
breaks) added to each fixture, matched by uuid.
"""
import json
import runpy
import sys
from pathlib import Path

argv = sys.argv[sys.argv.index("--") + 1 :]
src, out = argv[0], argv[1]
runpy.run_path(str(Path(__file__).with_name("blenderdmx_readback.py")), run_name="__main__")

import bpy  # noqa: E402  (already loaded by the readback)

loaded = {
    f.uuid.upper(): ([c.attribute for c in f.channels], sum(b.channels_count for b in f.dmx_breaks))
    for f in bpy.context.scene.dmx.fixtures
}
record = json.loads(Path(out).read_text())
for f in record["fixtures"]:
    f["channels"], f["footprint"] = loaded.get(f["uuid"].upper(), (None, None))
Path(out).write_text(json.dumps(record, indent=1))
print(f"channels added for {sum(f['channels'] is not None for f in record['fixtures'])} fixtures")
