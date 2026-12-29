"""Import a layout GLB in Blender and compare each material with the values in the file (#568).

    python -I scripts/receiving/check_gltf_materials.py FILE.glb [--self-test]
"""
import json
import struct
import sys
import tempfile
from pathlib import Path

import bpy


def parts(data):
    size = struct.unpack_from("<I", data, 12)[0]
    return json.loads(data[20:20 + size]), data[20 + size:]


def palette(data):
    """The palette materials that the file holds, by ID."""
    return {m["extras"]["materialId"]: m["pbrMetallicRoughness"] for m in parts(data)[0]["materials"] if "materialId" in m.get("extras", {})}


def imported(data):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "file.glb"
        path.write_bytes(data)
        bpy.ops.import_scene.gltf(filepath=str(path))
    found = {}
    for material in bpy.data.materials:
        if "materialId" in material:
            shader = next(n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
            found[material["materialId"]] = {
                "baseColorFactor": list(shader.inputs["Base Color"].default_value),
                "metallicFactor": shader.inputs["Metallic"].default_value,
                "roughnessFactor": shader.inputs["Roughness"].default_value,
            }
    return found


def differences(wanted, found):
    flat = lambda v: v if isinstance(v, list) else [v]
    return [f"{i} {key}" for i, values in wanted.items() for key, value in values.items()
            if i not in found or any(abs(a - b) > 1e-6 for a, b in zip(flat(value), flat(found[i][key]), strict=True))]


def main(path, self_test):
    data = Path(path).read_bytes()
    wanted, found = palette(data), imported(data)
    assert wanted, "the file has no palette material"
    assert not differences(wanted, found), differences(wanted, found)
    result = {"reader": "Blender", "version": bpy.app.version_string, "tolerance": 1e-6, "materials": found}
    if self_test:
        # The same file with each value changed has to be noticed.
        doc, rest = parts(data)
        noticed = []
        for key, value in (("baseColorFactor", [0.5, 0.5, 0.5, 1]), ("metallicFactor", 0.5), ("roughnessFactor", 0.123)):
            changed = json.loads(json.dumps(doc))
            for m in changed["materials"]:
                m["pbrMetallicRoughness"][key] = value
            text = json.dumps(changed).encode()
            text += b" " * (-len(text) % 4)
            altered = struct.pack("<4sIIII", b"glTF", 2, 20 + len(text) + len(rest), len(text), 0x4E4F534A) + text + rest
            assert any(d.endswith(key) for d in differences(wanted, imported(altered))), f"not noticed: {key}"
            noticed.append(key)
        result["negativeControls"] = noticed
    print(json.dumps({**result, "status": "pass"}, indent=2))


if __name__ == "__main__":
    main(sys.argv[1], "--self-test" in sys.argv[2:])
