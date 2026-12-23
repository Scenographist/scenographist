"""Import one handoff file into Blender and dump what Blender received (#148).

Runs inside Blender, with its bundled importers and their default options,
which is what a designer gets from File > Import:

    blender -b --factory-startup --python scripts/receiving/blender_readback.py \
        -- <gltf|usd|dxf> <input file> <output.json>

The dump records, per mesh object: name, custom properties (glTF extras
arrive as custom properties), material slot names, and the world-space
positions of its unique vertices in Blender's own frame (Z up, scene units).
It also records the Blender version, the importer used and the scene's unit
settings. It judges nothing; scripts/receiving/check_blender.py compares the
dump with the source scene.
"""

import json
import sys

import bpy

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
if len(argv) != 3:
    raise SystemExit("usage: ... -- <gltf|usd|dxf> <input> <output.json>")
fmt, source, out = argv

# An empty scene: factory startup still adds a cube, a camera and a light.
bpy.ops.wm.read_factory_settings(use_empty=True)

importers = {
    "gltf": lambda: bpy.ops.import_scene.gltf(filepath=source),
    "usd": lambda: bpy.ops.wm.usd_import(filepath=source),
}
if fmt == "dxf":
    import addon_utils

    addon_utils.enable("io_import_dxf", default_set=True)
    importers["dxf"] = lambda: bpy.ops.import_scene.dxf(filepath=source)
result = importers[fmt]()
if "FINISHED" not in result:
    raise SystemExit(f"Blender's {fmt} importer returned {result}")

depsgraph = bpy.context.evaluated_depsgraph_get()


def plain(value):
    """Custom properties as JSON-safe values (ID properties are not)."""
    if hasattr(value, "to_dict"):
        return value.to_dict()
    if hasattr(value, "to_list"):
        return value.to_list()
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


objects = []
for obj in bpy.context.scene.objects:
    record = {
        "name": obj.name,
        "type": obj.type,
        "parent": obj.parent.name if obj.parent else None,
        "properties": {k: plain(obj[k]) for k in obj.keys() if not k.startswith("_")},
        "materials": [s.material.name for s in getattr(obj, "material_slots", []) if s.material],
        "matrixWorld": [list(row) for row in obj.matrix_world],
    }
    if obj.type == "MESH":
        mesh = obj.evaluated_get(depsgraph).to_mesh()
        world = obj.matrix_world
        unique = {tuple(round(c, 6) for c in (world @ v.co)) for v in mesh.vertices}
        record["vertices"] = sorted(unique)
        record["faces"] = len(mesh.polygons)
        obj.evaluated_get(depsgraph).to_mesh_clear()
    objects.append(record)

units = bpy.context.scene.unit_settings
dump = {
    "tool": "Blender",
    "version": bpy.app.version_string,
    "build": {
        "hash": bpy.app.build_hash.decode() if isinstance(bpy.app.build_hash, bytes) else str(bpy.app.build_hash),
        "platform": bpy.app.build_platform.decode() if isinstance(bpy.app.build_platform, bytes) else str(bpy.app.build_platform),
    },
    "importer": {"format": fmt, "options": "defaults"},
    "source": source.replace("\\", "/").split("/")[-1],
    "units": {"system": units.system, "scale_length": units.scale_length},
    "objects": objects,
}
with open(out, "w", encoding="utf-8") as f:
    json.dump(dump, f, indent=1, ensure_ascii=False)
print(f"read back {len(objects)} objects from {dump['source']} with Blender {dump['version']}")
