"""Read a #145 publication drop's engine/scene.glb back in Blender (#148 receiver).

Runs inside Blender. It uses the bundled glTF importer with its default
options, local file only, as File > Import does:

    blender -b --factory-startup --python scripts/receiving/blender_publication_readback.py \
        -- <drop>/files/engine/scene.glb <readback.json>

It writes the list that check_publication.py --returned reads, in Blender's
own frame (Z up, metres), so it is compared with --frame z-up-right.

Each object identified by the glTF extras `id` gives:
  - location, rotation_matrix and scale, decomposed from matrix_world;
  - material: the materialId of the material on its faces, read per polygon
    (material_index to slot). If its faces carry more than one material, or
    any face has none, it is reported as a list, which the checker flags;
  - proxy: from the provenance and asset extras, as the GLB check reads them.

It also records Blender's version, build and units, the importer, and per
object the face count and each face material's count. It judges nothing.
"""

import json
import sys
from collections import Counter

import bpy

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
if len(argv) != 2:
    raise SystemExit("usage: ... -- <scene.glb> <readback.json>")
source, out = argv

bpy.ops.wm.read_factory_settings(use_empty=True)
result = bpy.ops.import_scene.gltf(filepath=source)
if "FINISHED" not in result:
    raise SystemExit(f"Blender's glTF importer returned {result}")

objects, faces = [], {}
for obj in bpy.context.scene.objects:
    if obj.type != "MESH" or "id" not in obj.keys():
        continue
    loc, quat, scale = obj.matrix_world.decompose()
    slots = [s.material for s in obj.material_slots]
    per_face = Counter()
    for poly in obj.data.polygons:
        m = slots[poly.material_index] if poly.material_index < len(slots) else None
        per_face[(m.get("materialId") if m is not None and "materialId" in m.keys() else None, m.name if m else None)] += 1
    ids = sorted({k[0] for k in per_face}, key=str)
    material = ids[0] if len(ids) == 1 else ids
    provenance = obj.get("provenance")
    objects.append({
        "id": obj["id"],
        "name": obj.name,
        "location": list(loc),
        "rotation_matrix": [list(r) for r in quat.to_matrix()],
        "scale": list(scale),
        "material": material,
        "proxy": provenance != "exact" or "asset" in obj.keys(),
    })
    faces[obj["id"]] = {
        "faces": len(obj.data.polygons),
        "slots": [m.name if m else None for m in slots],
        "faceMaterials": [{"materialId": k[0], "name": k[1], "faces": n} for k, n in sorted(per_face.items(), key=str)],
    }

objects.sort(key=lambda o: o["id"])
units = bpy.context.scene.unit_settings
meta = {
    "tool": "Blender",
    "version": bpy.app.version_string,
    "build": bpy.app.build_hash.decode() if isinstance(bpy.app.build_hash, bytes) else bpy.app.build_hash,
    "importer": "import_scene.gltf, default options",
    "units": {"system": units.system, "scale_length": units.scale_length},
    "source": source,
    "faces": faces,
}
with open(out, "w") as f:
    json.dump(objects, f, indent=1)
with open(out.replace(".json", "") + ".meta.json", "w") as f:
    json.dump(meta, f, indent=1)
print(f"read back {len(objects)} objects from {source}")
