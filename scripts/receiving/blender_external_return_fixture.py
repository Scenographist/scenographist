"""Synthetic #561 independent return. Run with Blender's bpy package or from the Blender Python CLI.

    python -I scripts/receiving/blender_external_return_fixture.py -- FIXTURE_DIR

Only the fixture's explicit rename/material changes are returned. Transform edits
use the normalized JSON contract and are exercised by independent Worker tests.
"""
import hashlib
import json
import sys
from pathlib import Path

import bpy

if "--" not in sys.argv or len(sys.argv[sys.argv.index("--") + 1:]) != 1:
    raise SystemExit("Expected -- FIXTURE_DIR")
root = Path(sys.argv[-1])
sent = json.loads((root / "sent.json").read_text())
edits = json.loads((root / "case-edits.json").read_text())
entry = next(f for f in sent["files"] if f["path"] == "engine/scene.glb")
source = root / "sent.glb"
if hashlib.sha256(source.read_bytes()).hexdigest() != entry["sha256"]:
    raise SystemExit("Sent geometry digest changed")

bpy.ops.wm.read_factory_settings(use_empty=True)
if "FINISHED" not in bpy.ops.import_scene.gltf(filepath=str(source)):
    raise SystemExit("Blender glTF import did not complete")

result = []
for patch in edits["objects"]:
    key = patch["occurrenceId"]
    matches = [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and obj.get("id") == key]
    if len(matches) != 1:
        raise SystemExit(f"Unresolved Blender object identity {key}")
    obj, changes = matches[0], patch["properties"]
    if "name" in changes:
        obj.name = changes["name"]
    if "materialId" in changes:
        material = [m for m in bpy.data.materials if m.get("materialId") == changes["materialId"]]
        if len(material) != 1 or len(obj.material_slots) != 1:
            raise SystemExit("Ambiguous fixture material")
        obj.material_slots[0].link = "OBJECT"
        obj.material_slots[0].material = material[0]
    props = {}
    if "name" in changes:
        props["name"] = obj.name
    if "materialId" in changes:
        props["materialId"] = obj.material_slots[0].material.get("materialId")
    result.append({"sourceId": obj.get("id"), "occurrenceId": obj.get("id"), "action": "observe", "properties": props})

record = {**edits, "objects": result}
(root / "returned.json").write_text(json.dumps(record, indent=2) + "\n")
print(json.dumps({"tool": "Blender", "version": bpy.app.version_string,
                  "build": bpy.app.build_hash.decode(), "sourceSha256": entry["sha256"], "observations": result}))
