"""Install a BlenderDMX extension zip into this Blender's user_default repository.

Run with BLENDER_USER_RESOURCES pointing at an empty directory, so the user's
own Blender configuration is never touched:
  python install_blenderdmx.py <blender_dmx.zip>
"""
import sys

import bpy

result = bpy.ops.extensions.package_install_files(
    filepath=sys.argv[-1], repo="user_default", enable_on_install=True
)
if result != {"FINISHED"}:
    raise SystemExit(f"BlenderDMX install failed: {result}")
bpy.ops.wm.save_userpref()
